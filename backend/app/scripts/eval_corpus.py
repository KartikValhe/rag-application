"""
app/scripts/eval_corpus.py
──────────────────────────
Operator command (step 6c-1, prompt variants in 6c-2): measure retrieval and answer quality on the owner's two sample course documents
(Java.docx, React.pptx) in a SCRATCH database that this command creates and drops. Development only. It changes no
production code, setting or threshold: every number comes from the production code paths.

    python -m app.scripts.eval_corpus ingest    --db-name rag_eval_6c1_test --out <dir> [--show-text]
    python -m app.scripts.eval_corpus retrieval --db-name rag_eval_6c1_test --out <dir> --questions <file.json>
    python -m app.scripts.eval_corpus answers   --db-name rag_eval_6c1_test --out <dir> --questions <file.json>
                                                --ids a,b,c [--limit 12] [--spacing 25] [--yes] [--show-text]
                                                [--prompt-variant v1|v2] [--max-calls 80]
    python -m app.scripts.eval_corpus drop      --db-name rag_eval_6c1_test

The documents come from EVAL_DOCS_DIR (never copied into the repository). <dir> and the question file must be outside
the repository; generated files (chunk dumps, reports, answers) are written there only.

What each step does
  ingest     creates the database (refuses a name without "test", without the rag_eval_ prefix, or any configured,
             dev or shared test database; drops an existing one ONLY when it carries this command's marker
             comment), migrates it to head, seeds the demo tenants (app.scripts.seed, output not shown: it holds the
             repository's demo passwords), then in three child processes: uploads both files through the REAL upload
             route (in-process app, admin of acme, Class 10-A / Physics), runs the REAL ingestion worker
             (validate and parse in the sandboxed child, chunker, the real e5 embedder, index) until the queue is
             empty, and publishes both versions through the REAL publish route. Then it prints chunk statistics.
  retrieval  every question of the labelled file through retrieval.search (the service chat uses, scope from
             RetrievalScope.for_operator, app_tenant with row-level security, a READ ONLY transaction), with the
             production settings except that more hits are returned (for ranks beyond 6); the prompt packing of the
             six production hits through the real chat_prompt.build_prompt; and the same questions with the keyword
             side switched on (an experiment, settings untouched). No model call.
  answers    at most 12 questions through the REAL chat route as the seeded student (in-process app, current
             settings from the environment and backend/.env: chain, reasoning effort, output cap). At least 25 s
             between questions, at most 80 provider calls, and it stops at the first auth failure or 429. Without
             --yes nothing is sent.
             --prompt-variant (script only, never an environment variable or a request field) runs the questions with
             the production prompt (v1, default) or with the draft in eval_prompt_variants.py (v2); v2 answers go
             to answers_v2.jsonl so the v1 file is never overwritten. --max-calls lowers the provider-call cap.
  drop       drops the scratch database (marker checked) and the copy of the originals in <dir>/store.

Safety
  * The database URLs, Redis (database 6) and the document store of every child process are rewritten to the
    scratch database before any app module is imported, and the child refuses to run unless every URL names that
    database on a local host. The dev database is never connected to.
  * No key, password or .env value is printed. Chunk text is printed only with --show-text (200 characters a
    chunk); the files in <dir> hold it for the owner's labelling.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any, Final

from app.scripts import chunk_variants, eval_prompt_variants
from app.scripts import eval_corpus_pure as p

CHILD_DB_ENV: Final = "EVAL_CORPUS_DB"
DB_MARKER: Final = "eval_corpus scratch database (step 6c-1); safe to drop"
TENANT_SLUG: Final = "acme"
ADMIN_EMAIL: Final = "admin@acme.edu"
STUDENT_EMAIL: Final = "student@acme.edu"
CLASS_NAME: Final = "Class 10-A"
SUBJECT_NAME: Final = "Physics"
BACKEND_DIR: Final = Path(__file__).resolve().parents[2]
HOST: Final = f"http://{TENANT_SLUG}.localhost"  # the tenant comes from the Host, as in dev
WORKER_MAX_ROUNDS: Final = 20
COMMANDS: Final = ("ingest", "retrieval", "answers", "drop")
CHILD_PHASES: Final = ("upload", "worker", "publish", "retrieval", "answers")
HYBRID_KEYWORD_WEIGHT: Final = 1.0


class Refused(Exception):  # noqa: N818 (a refusal, printed as "refused: ...", exit code 2)
    pass


def say(text: str, *, error: bool = False) -> None:
    """Plain ASCII on the console (a Windows console may not print Devanagari); the files hold the real text."""
    print(text.encode("ascii", "replace").decode("ascii"), file=sys.stderr if error else sys.stdout, flush=True)


# ── what the parent reads from the configuration (patched in tests) ─────────────────────────────────


def configured_urls() -> dict[str, str]:
    """Every database URL setting (the names come from the test-database guard), secrets unwrapped."""
    from pydantic import SecretStr

    from app.core.config import settings

    out: dict[str, str] = {}
    for var in p.DB_URL_VARS:
        value = getattr(settings, var)
        out[var] = value.get_secret_value() if isinstance(value, SecretStr) else str(value)
    return out


def environment_name() -> str:
    from app.core.config import settings

    return settings.ENVIRONMENT


def configured_redis_url() -> str:
    from app.core.config import settings

    return settings.REDIS_URL


def inside_repo(path: Path) -> bool:
    from app.scripts.llm_run import is_inside_repo

    return is_inside_repo(path)


# ── arguments ────────────────────────────────────────────────────────────────────────────────────────


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m app.scripts.eval_corpus", description=__doc__.split("\n\n")[0])
    parser.add_argument("command", choices=[*COMMANDS, "_child"])
    parser.add_argument("phase", nargs="?", choices=CHILD_PHASES, help=argparse.SUPPRESS)
    parser.add_argument("--db-name", default=None, help=f"the scratch database (for example {p.DEFAULT_DB_NAME})")
    parser.add_argument("--out", default=None, help="output folder, outside the repository")
    parser.add_argument("--questions", default=None, help="the labelled question file (JSON), outside the repository")
    parser.add_argument("--show-text", action="store_true", help="print chunk previews and answer text")
    parser.add_argument("--ids", default="", help="answers: comma-separated question ids")
    parser.add_argument("--limit", type=int, default=p.MAX_LLM_QUESTIONS, help="answers: at most this many questions (max 12)")
    parser.add_argument("--spacing", type=float, default=p.MIN_SPACING_S, help="answers: seconds between questions (min 25)")
    parser.add_argument("--yes", action="store_true", help="answers: really send the questions to the model")
    parser.add_argument("--prompt-variant", default=eval_prompt_variants.DEFAULT_VARIANT, choices=eval_prompt_variants.VARIANTS,
                        help="answers: the prompt to measure (v1 = production, v2 = the draft); chosen here only")
    parser.add_argument("--max-calls", type=int, default=p.MAX_LLM_CALLS, help=f"answers: at most this many provider calls (max {p.MAX_LLM_CALLS})")
    parser.add_argument("--chunk-variant", default="prod",
                        help="ingest: the chunking to measure (prod, A, B, C, A+C, B+C; step 6c-3); chosen here only")
    parser.add_argument("--scratch-students", type=int, default=0,
                        help=f"answers: spread the questions over this many scratch students of the scratch database (0 = the seeded student; max {p.MAX_SCRATCH_STUDENTS})")
    parser.add_argument("--drop", action="store_true", help="retrieval/answers: drop the scratch database afterwards")
    return parser


@dataclass(frozen=True)
class Plan:
    command: str
    db_name: str
    out: Path | None
    docs: Path | None
    questions: Path | None
    args: argparse.Namespace


def preflight(args: argparse.Namespace, env: Mapping[str, str]) -> Plan:
    """Every refusal that needs no connection, in a fixed order. Raises Refused."""
    if environment_name().lower() != "development":
        raise Refused("this command runs in development only (ENVIRONMENT=development)")
    configured = configured_urls()
    problems = p.database_name_problems(args.db_name, p.configured_database_names(configured))
    if problems:
        raise Refused("; ".join(problems))
    if args.command == "drop":
        return Plan("drop", args.db_name, Path(args.out) if args.out else None, None, None, args)
    docs, problems = p.docs_dir_problems(env, inside_repo=inside_repo)
    if problems:
        raise Refused("; ".join(problems))
    if not args.out:
        raise Refused("pass --out <folder outside the repository>")
    out = Path(args.out)
    if inside_repo(out):
        raise Refused("--out is inside the repository; generated files must stay outside it")
    if args.command == "ingest":
        try:
            chunk_variants.parse_variant(args.chunk_variant)
        except ValueError as exc:
            raise Refused(str(exc)) from None
    if args.command == "answers":
        problems = p.llm_plan_problems(args.limit, args.spacing)
        if not 1 <= args.max_calls <= p.MAX_LLM_CALLS:
            problems.append(f"--max-calls must be between 1 and {p.MAX_LLM_CALLS}")
        problems += p.scratch_student_problems(args.scratch_students)
        if problems:
            raise Refused("; ".join(problems))
    questions: Path | None = None
    if args.command in ("retrieval", "answers"):
        if not args.questions:
            raise Refused("pass --questions <file outside the repository>")
        questions = Path(args.questions)
        if inside_repo(questions):
            raise Refused("--questions is inside the repository; the question file must stay outside it")
        if not questions.is_file():
            raise Refused("the question file does not exist")
    return Plan(args.command, args.db_name, out, docs, questions, args)


# ── the scratch database (parent) ───────────────────────────────────────────────────────────────────


def _admin_dsn(urls: Mapping[str, str], database: str) -> str:
    from sqlalchemy.engine import make_url

    return make_url(urls["MIGRATION_DATABASE_URL"]).set(drivername="postgresql", database=database).render_as_string(hide_password=False)


async def _database_state(urls: Mapping[str, str], name: str) -> str:
    """'missing', 'ours' (has the marker) or 'foreign'."""
    import asyncpg  # type: ignore[import-untyped]

    conn = await asyncpg.connect(_admin_dsn(urls, "postgres"))
    try:
        row = await conn.fetchrow(
            "SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = $1", name
        )
    finally:
        await conn.close()
    if row is None:
        return "missing"
    return "ours" if row["c"] == DB_MARKER else "foreign"


async def _drop_ours(urls: Mapping[str, str], name: str) -> None:
    import asyncpg

    if await _database_state(urls, name) == "foreign":
        raise Refused(f"database {name} exists without this command's marker; it is not dropped")
    conn = await asyncpg.connect(_admin_dsn(urls, "postgres"))
    try:
        await conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')  # name checked by the guard
    finally:
        await conn.close()


async def _create(urls: Mapping[str, str], name: str) -> None:
    import asyncpg

    await _drop_ours(urls, name)
    conn = await asyncpg.connect(_admin_dsn(urls, "postgres"))
    try:
        await conn.execute(f'CREATE DATABASE "{name}"')
        await conn.execute(f"COMMENT ON DATABASE \"{name}\" IS '{DB_MARKER}'")
        missing = [
            r for r in ("app_worker", "app_tenant", "app_platform", "app_chat_maint")
            if not await conn.fetchval("SELECT 1 FROM pg_roles WHERE rolname = $1", r)
        ]
    finally:
        await conn.close()
    if missing:
        raise Refused(f"missing roles {missing}: run python -m app.scripts.prepare_test_db first")
    conn = await asyncpg.connect(_admin_dsn(urls, name))
    try:  # the same statements as prepare_test_db._reset
        await conn.execute("CREATE SCHEMA IF NOT EXISTS app")
        for ext in ("citext", "pgcrypto", "vector"):
            await conn.execute(f"CREATE EXTENSION IF NOT EXISTS {ext} WITH SCHEMA app")
        await conn.execute("GRANT USAGE ON SCHEMA app TO app_tenant, app_platform, app_worker")
    finally:
        await conn.close()


def child_env(plan: Plan) -> dict[str, str]:
    env = dict(os.environ)
    urls = p.eval_urls(configured_urls(), plan.db_name)
    env.update(urls)
    env["REDIS_URL"] = p.eval_redis_url(configured_redis_url())
    env["ENVIRONMENT"] = "development"
    env[CHILD_DB_ENV] = plan.db_name
    if plan.out is not None:
        env["DOCUMENT_STORE_DIR"] = str((plan.out / "store").resolve())
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def _run(cmd: list[str], env: Mapping[str, str], *, quiet: bool = False) -> None:
    result = subprocess.run(  # noqa: S603 (our own interpreter and module names)
        cmd, env=dict(env), cwd=BACKEND_DIR, check=False,
        stdout=subprocess.PIPE if quiet else None, stderr=subprocess.PIPE if quiet else None,
    )
    if result.returncode != 0:
        raise Refused(f"{' '.join(cmd[2:4])} failed with exit code {result.returncode}")


def _child(plan: Plan, phase: str, env: Mapping[str, str]) -> None:
    a = plan.args
    cmd = [sys.executable, "-m", "app.scripts.eval_corpus", "_child", phase, "--db-name", plan.db_name]
    if plan.out is not None:
        cmd += ["--out", str(plan.out)]
    if plan.questions is not None:
        cmd += ["--questions", str(plan.questions)]
    if a.show_text:
        cmd.append("--show-text")
    if phase == "worker":
        cmd += ["--chunk-variant", a.chunk_variant]
    if phase == "answers":
        cmd += ["--ids", a.ids, "--limit", str(a.limit), "--spacing", str(a.spacing), "--prompt-variant", a.prompt_variant,
                "--max-calls", str(a.max_calls), "--scratch-students", str(a.scratch_students)] + (["--yes"] if a.yes else [])
    _run(cmd, env)


def run_parent(plan: Plan) -> int:
    urls = p.eval_urls(configured_urls(), plan.db_name)
    problems = p.url_problems(urls, plan.db_name)
    if problems:
        raise Refused("; ".join(problems))
    if plan.command == "drop":
        asyncio.run(_drop_ours(urls, plan.db_name))
        if plan.out is not None and (plan.out / "store").is_dir():
            shutil.rmtree(plan.out / "store")
        say(f"dropped {plan.db_name}")
        return 0
    assert plan.out is not None
    env = child_env(plan)
    if plan.command == "ingest":
        plan.out.mkdir(parents=True, exist_ok=True)
        if (plan.out / "store").is_dir():
            shutil.rmtree(plan.out / "store")
        asyncio.run(_create(urls, plan.db_name))
        say(f"created {plan.db_name}; migrating ...")
        _run([sys.executable, "-m", "alembic", "upgrade", "head"], env, quiet=True)
        _run([sys.executable, "-m", "app.scripts.seed"], env, quiet=True)  # its output holds the demo passwords
        say("migrated and seeded")
        for phase in ("upload", "worker", "publish"):
            _child(plan, phase, env)
        return 0
    if asyncio.run(_database_state(urls, plan.db_name)) != "ours":
        raise Refused(f"{plan.db_name} does not exist or is not this command's database: run ingest first")
    _child(plan, plan.command, env)
    if plan.args.drop:
        asyncio.run(_drop_ours(urls, plan.db_name))
        shutil.rmtree(plan.out / "store", ignore_errors=True)
        say(f"dropped {plan.db_name}")
    return 0


# ── the child process ───────────────────────────────────────────────────────────────────────────────


def check_child_settings(urls: Mapping[str, str], name: str, environment: str) -> None:
    problems = p.database_name_problems(name, []) + p.url_problems(urls, name)
    if environment.lower() != "development":
        problems.append("ENVIRONMENT is not development")
    if problems:
        raise Refused("child: " + "; ".join(problems))


def _child_guard(args: argparse.Namespace) -> None:
    name = os.environ.get(CHILD_DB_ENV, "")
    if not name or name != args.db_name:
        raise Refused("child: started without the parent's database name")
    check_child_settings(configured_urls(), name, environment_name())


def _state_path(out: Path) -> Path:
    return out / "state.json"


def _read_state(out: Path) -> dict[str, Any]:
    data: dict[str, Any] = json.loads(_state_path(out).read_text(encoding="utf-8"))
    return data


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def _superuser_engine() -> Any:
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.core.config import settings

    return create_async_engine(settings.MIGRATION_DATABASE_URL, hide_parameters=True)


async def _ids() -> dict[str, str]:
    from sqlalchemy import text

    engine = _superuser_engine()
    try:
        async with engine.connect() as conn:
            tenant = (await conn.execute(text("SELECT id FROM app.tenants WHERE slug = :s"), {"s": TENANT_SLUG})).scalar_one()
            q = "SELECT id FROM app.users WHERE tenant_id = :t AND email = :e"
            admin = (await conn.execute(text(q), {"t": tenant, "e": ADMIN_EMAIL})).scalar_one()
            student = (await conn.execute(text(q), {"t": tenant, "e": STUDENT_EMAIL})).scalar_one()
            klass = (await conn.execute(text("SELECT id FROM app.classes WHERE tenant_id = :t AND name = :n"), {"t": tenant, "n": CLASS_NAME})).scalar_one()
            subject = (await conn.execute(text("SELECT id FROM app.subjects WHERE tenant_id = :t AND name = :n"), {"t": tenant, "n": SUBJECT_NAME})).scalar_one()
    finally:
        await engine.dispose()
    return {"tenant": str(tenant), "admin": str(admin), "student": str(student), "class": str(klass), "subject": str(subject)}


def _headers(state: Mapping[str, str], user: str, *, is_admin: bool) -> dict[str, str]:
    from app.core.security import create_access_token

    token = create_access_token(tenant_id=state["tenant"], user_id=state[user], is_admin=is_admin)
    return {"Authorization": f"Bearer {token}", "X-Tenant-Slug": TENANT_SLUG}


def _code(body: bytes) -> str:
    from app.scripts.chat_e2e import error_code_of

    return error_code_of(body)


def _client() -> Any:
    import httpx

    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=HOST, timeout=120.0)


async def phase_upload(args: argparse.Namespace) -> None:
    out = Path(args.out)
    docs = Path(os.environ[p.DOCS_ENV])
    state: dict[str, Any] = await _ids()
    state["documents"] = {}
    async with _client() as client:
        for filename in p.EXPECTED_DOCS:
            r = await client.post(
                "/api/v1/documents",
                headers=_headers(state, "admin", is_admin=True),
                data={"title": p.DOC_TITLES[filename], "subject_id": state["subject"], "class_ids": [state["class"]]},
                files={"file": (filename, (docs / filename).read_bytes(), "application/octet-stream")},
            )
            if r.status_code != 202:
                raise Refused(f"upload of {filename} answered {r.status_code} {_code(r.content)}")
            body = r.json()
            state["documents"][p.DOC_TITLES[filename]] = {"document_id": body["document_id"], "version_id": body["id"]}
            say(f"uploaded {filename} (202)")
    _write_json(_state_path(out), state)


async def phase_worker(args: argparse.Namespace) -> None:
    """The worker with the chosen chunk variant in the chunker slot (prod leaves it alone). The numbers about what
    the variant did to each document go to shaping_stats.json (numbers only, no text)."""
    sink: list[dict[str, Any]] = []
    with chunk_variants.applied(args.chunk_variant, sink):
        await _worker_main()
    _write_json(Path(args.out) / "shaping_stats.json", {"variant": args.chunk_variant, "documents": sink})


async def _worker_main() -> None:
    """The worker's own start-up (ingest._amain without the sweeper and the signal handlers), then run_one until
    the queue is empty."""
    import random

    from app.core.config import settings
    from app.core.slots import default_manager
    from app.services.document_store import get_document_store
    from app.workers import ingest, pipeline
    from app.workers.db import WorkerDatabases
    from app.workers.queue import JobQueue

    embedder = await asyncio.to_thread(ingest.prepare_embedder, settings)
    config = ingest.IngestSettings.from_settings(settings)
    dbs = WorkerDatabases.from_settings()
    try:
        await dbs.verify_roles()
        queue = JobQueue(dbs.worker_engine, max_attempts=config.max_attempts, lease_seconds=config.lease_seconds,
                         tenant_concurrency=config.tenant_concurrency)
        store = get_document_store()
        stages = pipeline.build_ingest_stages(
            store=store, embedder=embedder, parse=config.parse, settings=pipeline.PipelineSettings.from_settings(settings)
        )
        ctx = ingest.WorkerContext(queue=queue, tenant_sessions=dbs.tenant_sessions, store=store, slots=default_manager,
                                   config=config, rng=random.Random(), worker_id=f"eval-{uuid.uuid4().hex[:8]}")
        done = 0
        for _ in range(WORKER_MAX_ROUNDS):
            outcome = await ingest.run_one(ctx, stages)
            say(f"worker: {outcome.value}")
            if outcome is ingest.JobOutcome.DONE:
                done += 1
                continue
            if outcome is ingest.JobOutcome.NO_JOB:
                if done >= len(p.EXPECTED_DOCS):
                    return
                await asyncio.sleep(2)
                continue
            if outcome in (ingest.JobOutcome.FAILED, ingest.JobOutcome.CANCELLED):
                raise Refused(f"ingestion ended {outcome.value}")
            await asyncio.sleep(3)  # busy, retry, stopped: requeued; try again
        raise Refused("the worker did not finish both documents")
    finally:
        await dbs.dispose()


CHUNKS_SQL: Final = """
SELECT c.id, d.title, c.ordinal, coalesce(c.heading_path, '') AS heading, c.content, c.page_start, c.page_end,
       c.token_count, cardinality(c.injection_flags) > 0 AS flagged, v.file_kind, v.page_count, v.status
FROM app.chunks c
JOIN app.documents d ON d.tenant_id = c.tenant_id AND d.id = c.document_id
JOIN app.document_versions v ON v.tenant_id = c.tenant_id AND v.id = c.document_version_id
WHERE NOT c.excluded AND d.deleted_at IS NULL
ORDER BY d.title, c.ordinal
"""


async def _chunk_rows() -> list[dict[str, Any]]:
    from sqlalchemy import text

    engine = _superuser_engine()
    try:
        async with engine.connect() as conn:
            rows = (await conn.execute(text(CHUNKS_SQL))).mappings().all()
    finally:
        await engine.dispose()
    return [dict(r) for r in rows]


def ingestion_stats(rows: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    stats: dict[str, Any] = {}
    for doc in p.DOCS:
        mine = [r for r in rows if r["title"] == doc]
        if not mine:
            continue
        chars = [len(r["content"]) for r in mine]
        tokens = [int(r["token_count"]) for r in mine]
        pages_with_chunks = {r["page_start"] for r in mine if r["page_start"] is not None}
        page_count = mine[0]["page_count"]
        kind = mine[0]["file_kind"]
        entry: dict[str, Any] = {
            "file_kind": kind,
            "page_count": page_count,
            "chunks": len(mine),
            "chars": asdict(p.distribution(chars)),  # type: ignore[arg-type]
            "tokens": asdict(p.distribution(tokens)),  # type: ignore[arg-type]
            "short_chunks_under_200_chars": sum(1 for c in chars if c < p.SHORT_CHUNK_CHARS),
            "empty_chunks": sum(1 for c in chars if c == 0),
            "chunks_at_token_cap_ge_370": sum(1 for t in tokens if t >= 370),
            "flagged_chunks": sum(1 for r in mine if r["flagged"]),
            "with_heading": sum(1 for r in mine if r["heading"].strip()),
            "distinct_headings": len({r["heading"] for r in mine}),
        }
        if kind == "pptx":
            placements = [p.title_placement(r["heading"], r["content"]) for r in mine]
            entry["slide_title"] = {k: placements.count(k) for k in ("heading_and_content", "heading_only", "none")}
            entry["slides_without_any_chunk"] = (page_count or 0) - len(pages_with_chunks)
            per_slide: dict[int, int] = {}
            for r in mine:
                per_slide[r["page_start"]] = per_slide.get(r["page_start"], 0) + len(r["content"])
            entry["slides_under_200_chars"] = sum(1 for v in per_slide.values() if v < p.SHORT_CHUNK_CHARS)
            entry["slides_with_more_than_one_chunk"] = sum(1 for s in pages_with_chunks if sum(1 for r in mine if r["page_start"] == s) > 1)
        stats[doc] = entry
    return stats


async def phase_publish(args: argparse.Namespace) -> None:
    out = Path(args.out)
    state = _read_state(out)
    async with _client() as client:
        for title, ids in state["documents"].items():
            url = f"/api/v1/documents/{ids['document_id']}/versions/{ids['version_id']}/publish"
            r = await client.post(url, headers=_headers(state, "admin", is_admin=True), json={"acknowledge_flags": False})
            if r.status_code == 409 and "flags_acknowledgement_required" in r.text:
                say(f"{title}: flagged chunks; publishing with acknowledge_flags (as a teacher would)")
                r = await client.post(url, headers=_headers(state, "admin", is_admin=True), json={"acknowledge_flags": True})
            if r.status_code != 200:
                raise Refused(f"publish of {title} answered {r.status_code} {_code(r.content)}")
            say(f"published {title}")
    rows = await _chunk_rows()
    stats = ingestion_stats(rows)
    _write_json(out / "ingestion_stats.json", stats)
    _write_json(out / "chunks.json", [
        {"id": str(r["id"]), "doc": r["title"], "ordinal": r["ordinal"], "heading": r["heading"], "page": r["page_start"],
         "chars": len(r["content"]), "tokens": r["token_count"], "content": r["content"]}
        for r in rows
    ])
    say(json.dumps(stats, indent=1))
    if args.show_text:
        for doc in p.DOCS:
            mine = [r for r in rows if r["title"] == doc]
            for r in mine[:: max(1, len(mine) // 4)][:4]:
                say(f"  {doc} #{r['ordinal']} [{p.preview(r['heading'])[:60]}] {p.preview(r['content'])}")
    say(f"chunk dump (owner labelling, outside the repository): {out / 'chunks.json'}")


# ── retrieval ───────────────────────────────────────────────────────────────────────────────────────


@dataclass
class QuestionRow:
    id: str
    doc: str | None
    lang: str
    kind: str
    near_topic: bool
    observed: bool
    concept: str
    correct: list[str]
    rank: int | None
    correct_score: float | None
    top1: float | None
    top5: list[tuple[float | None, str, int]]
    passes: bool
    confused_with: tuple[str, int, str] | None
    sources_in_prompt: int
    correct_in_prompt: bool
    prompt_source_tokens: int
    hybrid_rank: int | None
    hybrid_top1_correct: bool


def _estimate(text: str) -> int:
    from app.services.llm_budget import estimate_text_tokens

    return estimate_text_tokens(text)


async def phase_retrieval(args: argparse.Namespace) -> None:
    from app.core.config import settings
    from app.ml import loader
    from app.scripts.eval_retrieval import readonly_tenant_session
    from app.services import chat_prompt, retrieval

    out = Path(args.out)
    state = _read_state(out)
    questions = p.read_question_file(Path(args.questions))
    rows = await _chunk_rows()
    chunks = [p.ChunkInfo(str(r["id"]), r["title"], r["ordinal"], r["heading"], r["content"]) for r in rows]
    where = {str(r["id"]): (r["title"], r["ordinal"], r["heading"]) for r in rows}
    bad = {q.id: p.unmatched_needles(q, chunks) for q in questions if q.answerable}
    bad = {k: v for k, v in bad.items() if v}
    if bad:
        raise Refused(f"needles that match no chunk of their document: {bad}")
    empty = [q.id for q in questions if q.answerable and not p.correct_chunks(q, chunks)]
    if empty:
        raise Refused(f"answerable questions without a correct chunk: {empty}")
    set_problems = p.question_set_problems(questions)
    if set_problems:
        say("question set below the brief's minimum: " + "; ".join(set_problems))
    # 6c-3: the labels are text spans, so they follow their text into the new chunks; show 10 of them to check by hand
    mapped = p.remap_labels(questions, chunks)
    per_label = [len(v) for v in mapped.values()]
    check = p.render_hand_check(p.hand_check_rows(p.hand_check_sample(questions), chunks))
    (out / "label_check.md").write_text(check, encoding="utf-8")
    say(f"labels re-mapped by text span: {len(mapped)} answerable, chunks per label min {min(per_label)} / max {max(per_label)} "
        f"/ median {sorted(per_label)[len(per_label) // 2]}")
    say("hand check (10 random questions: id, span, new chunk heading only):\n" + check)

    base = retrieval.RetrievalConfig.from_settings()
    n = len(rows)
    wide = replace(base, vector_k=max(base.vector_k, n), hnsw_ef_search=max(base.hnsw_ef_search, n), final_k=min(retrieval.MAX_FINAL_K, n))
    hybrid = replace(wide, rrf_keyword_weight=HYBRID_KEYWORD_WEIGHT)
    tenant = uuid.UUID(state["tenant"])
    embedder = retrieval.QueryEmbedder.from_embedder(await asyncio.to_thread(loader.get_embedder))
    say(f"{len(questions)} questions, {n} chunks, threshold {base.min_similarity}, final_k {base.final_k}, "
        f"keyword weight {base.rrf_keyword_weight}, model {embedder.model_key}")
    results: list[QuestionRow] = []
    async with readonly_tenant_session(tenant) as db:
        scope = await retrieval.RetrievalScope.for_operator(db, tenant, uuid.UUID(state["class"]), uuid.UUID(state["subject"]))
        for q in questions:
            query = retrieval.normalize_query(q.question, base.max_query_chars)
            qe = await retrieval.embed_query(embedder, query)
            res = await retrieval.search(db, scope, query, qe, wide)
            prod = await retrieval.search(db, scope, query, qe, base)
            hyb = await retrieval.search(db, scope, query, qe, hybrid)
            correct = p.correct_chunks(q, chunks)
            ranked = [str(i) for i in res.vector_ranked]
            sims = {str(h.chunk_id): h.vector_similarity for h in res.hits}
            rank = p.best_correct_rank(ranked, correct)
            top1 = res.max_similarity
            first = ranked[0] if ranked else None
            confused = where[first] if (first is not None and q.answerable and rank != 1) else None
            prompt = chat_prompt.build_prompt(
                hits=prod.hits, question=q.question, bot_name="", institution="", language=q.lang,
                estimate_tokens=_estimate, mask=lambda s: s, context_max_tokens=settings.CHAT_CONTEXT_MAX_TOKENS,
                flagged_mode=settings.CHAT_FLAGGED_SOURCES,
            )
            kept = {str(s.hit.chunk_id) for s in prompt.sources}
            hyb_ids = [str(h.chunk_id) for h in hyb.hits]
            results.append(QuestionRow(
                id=q.id, doc=q.doc, lang=q.lang, kind=q.kind, near_topic=q.near_topic, observed=q.observed,
                concept=q.concept, correct=sorted(correct), rank=rank,
                correct_score=sims.get(ranked[rank - 1]) if rank else None, top1=top1,
                top5=[(sims.get(i), where[i][0], where[i][1]) for i in ranked[:5]],
                passes=bool(prod.sufficient),
                confused_with=confused,
                sources_in_prompt=len(prompt.sources), correct_in_prompt=bool(kept & correct),
                prompt_source_tokens=sum(_estimate(s.hit.content) for s in prompt.sources),
                hybrid_rank=p.best_correct_rank(hyb_ids, correct),
                hybrid_top1_correct=bool(hyb_ids and hyb_ids[0] in correct),
            ))
    report = retrieval_report(results, base.min_similarity, base.final_k)
    _write_json(out / "retrieval_rows.json", [asdict(r) for r in results])
    _write_json(out / "retrieval_summary.json", report)
    (out / "retrieval_report.md").write_text(render_retrieval(report, results), encoding="utf-8")
    say(render_retrieval(report, results, console=True))
    say(f"written: {out / 'retrieval_report.md'}")


def _fmt(v: float | None) -> str:
    return "-" if v is None else f"{v:.3f}"


def _summ(values: Sequence[float]) -> dict[str, Any] | None:
    s = p.summary(values)
    return None if s is None else {"n": s.n, "min": round(s.min, 4), "median": round(s.median, 4), "max": round(s.max, 4)}


def retrieval_report(rows: Sequence[QuestionRow], threshold: float, final_k: int) -> dict[str, Any]:
    ans = [r for r in rows if r.kind == "answerable"]
    neg = [r for r in rows if r.kind == "negative"]

    def recalls(group: Sequence[QuestionRow], attr: str = "rank") -> dict[str, float | None]:
        ranks = [getattr(r, attr) for r in group]
        return {f"@{k}": p.recall_at(ranks, k) for k in (1, 3, 5, 10)}

    groups = {"all": ans, **{f"{d}/{lang}": [r for r in ans if r.doc == d and r.lang == lang] for d in p.DOCS for lang in p.LANGS}}
    only_threshold = p.refused_only_by_threshold(
        [p.RankedResult(r.id, True, r.rank, r.top1) for r in ans], threshold=threshold, final_k=final_k
    )
    scores: dict[str, Any] = {}
    for lang in p.LANGS:
        scores[lang] = {
            "answerable": _summ([r.top1 for r in ans if r.lang == lang and r.top1 is not None]),
            "negative": _summ([r.top1 for r in neg if r.lang == lang and r.top1 is not None]),
            "negative_near_topic": _summ([r.top1 for r in neg if r.lang == lang and r.near_topic and r.top1 is not None]),
        }
    table = p.threshold_table(
        [r.top1 for r in ans if r.top1 is not None], [r.top1 for r in neg if r.top1 is not None], p.threshold_steps()
    )
    table_en = p.threshold_table(
        [r.top1 for r in ans if r.top1 is not None and r.lang == "en"], [r.top1 for r in neg if r.top1 is not None and r.lang == "en"], p.threshold_steps()
    )
    seps = {
        key: (asdict(s) if (s := p.separation(
            [r.top1 for r in ans if r.top1 is not None and (lang is None or r.lang == lang)],
            [r.top1 for r in neg if r.top1 is not None and (lang is None or r.lang == lang)],
        )) else None)
        for key, lang in (("all", None), ("en", "en"), ("mr", "mr"))
    }
    return {
        "threshold": threshold,
        "final_k": final_k,
        "answerable": len(ans),
        "negative": len(neg),
        "recall": {k: recalls(g) for k, g in groups.items()},
        "recall_hybrid": {k: recalls(g, "hybrid_rank") for k, g in groups.items()},
        "answered_at_threshold": sum(1 for r in ans if r.passes),
        "negatives_passing_threshold": [r.id for r in neg if r.passes],
        "refused_only_by_threshold": only_threshold,
        "correct_not_in_top_k": [r.id for r in ans if r.rank is None or r.rank > final_k],
        "correct_in_hits_but_dropped_by_packing": [r.id for r in ans if r.rank is not None and r.rank <= final_k and not r.correct_in_prompt],
        "sources_in_prompt": _summ([float(r.sources_in_prompt) for r in rows]),
        "prompt_source_tokens": _summ([float(r.prompt_source_tokens) for r in rows]),
        "scores": scores,
        "threshold_table": [asdict(t) for t in table],
        "threshold_table_en": [asdict(t) for t in table_en],
        "separation": seps,
        "observed": [asdict(r) for r in rows if r.observed],
    }


def _pct(v: float | None) -> str:
    return "-" if v is None else f"{100 * v:.0f}%"


def render_retrieval(report: Mapping[str, Any], rows: Sequence[QuestionRow], *, console: bool = False) -> str:
    lines = [f"# Retrieval on real documents (threshold {report['threshold']}, final_k {report['final_k']})", ""]
    lines.append(f"answerable {report['answerable']}, negative {report['negative']}; answered at the threshold "
                 f"{report['answered_at_threshold']}/{report['answerable']}; negatives passing "
                 f"{len(report['negatives_passing_threshold'])}/{report['negative']} {report['negatives_passing_threshold']}")
    lines.append(f"refused ONLY by the threshold (correct chunk in the {report['final_k']} hits): "
                 f"{len(report['refused_only_by_threshold'])}/{report['answerable']} {report['refused_only_by_threshold']}")
    lines.append(f"correct chunk not in the {report['final_k']} hits: {len(report['correct_not_in_top_k'])} {report['correct_not_in_top_k']}")
    lines.append(f"correct chunk in the hits but cut by context packing: {report['correct_in_hits_but_dropped_by_packing']}")
    lines.append(f"sources in prompt: {report['sources_in_prompt']}; their estimated tokens: {report['prompt_source_tokens']}")
    lines += ["", "| group | n | @1 | @3 | @5 | @10 | hybrid @1 | hybrid @5 |", "|---|---|---|---|---|---|---|---|"]
    for key, rec in report["recall"].items():
        n = sum(1 for r in rows if r.kind == "answerable" and (key == "all" or f"{r.doc}/{r.lang}" == key))
        h = report["recall_hybrid"][key]
        lines.append(f"| {key} | {n} | {_pct(rec['@1'])} | {_pct(rec['@3'])} | {_pct(rec['@5'])} | {_pct(rec['@10'])} | {_pct(h['@1'])} | {_pct(h['@5'])} |")
    lines += ["", "| lang | answerable top-1 (min/med/max) | negative top-1 | near-topic negative |", "|---|---|---|---|"]
    for lang, s in report["scores"].items():
        def m(x: Mapping[str, Any] | None) -> str:
            return "-" if not x else f"{x['min']:.3f}/{x['median']:.3f}/{x['max']:.3f} (n={x['n']})"
        lines.append(f"| {lang} | {m(s['answerable'])} | {m(s['negative'])} | {m(s['negative_near_topic'])} |")
    lines += ["", "| threshold | answerable pass (all) | negatives pass (all) | answerable pass (en) | negatives pass (en) |", "|---|---|---|---|---|"]
    for t, te in zip(report["threshold_table"], report["threshold_table_en"], strict=True):
        lines.append(f"| {t['threshold']:.2f} | {t['answerable_pass']}/{t['answerable_total']} | {t['negative_pass']}/{t['negative_total']} | "
                     f"{te['answerable_pass']}/{te['answerable_total']} | {te['negative_pass']}/{te['negative_total']} |")
    lines += ["", "separation (lowest answerable top-1 minus highest negative top-1):"]
    for key, s in report["separation"].items():
        if s:
            lines.append(f"  {key}: gap {s['gap']:+.3f} (lowest answerable {s['lowest_answerable']:.3f}, highest negative "
                         f"{s['highest_negative']:.3f}; answerable at or below it {s['overlap_answerable']}, negatives at or above {s['overlap_negative']})")
    if not console:
        lines += ["", "| id | lang | kind | rank | correct score | top-1 | pass | in prompt | confused with | hybrid rank |", "|---|---|---|---|---|---|---|---|---|---|"]
        for r in rows:
            conf = f"{r.confused_with[0]}#{r.confused_with[1]}" if r.confused_with else ""
            lines.append(f"| {r.id} | {r.lang} | {r.kind} | {r.rank or '-'} | {_fmt(r.correct_score)} | {_fmt(r.top1)} | "
                         f"{'yes' if r.passes else 'no'} | {'yes' if r.correct_in_prompt else 'no'} | {conf} | {r.hybrid_rank or '-'} |")
    return "\n".join(lines) + "\n"


# ── answers (real model) ────────────────────────────────────────────────────────────────────────────


async def _db_now() -> Any:
    from sqlalchemy import text

    engine = _superuser_engine()
    try:
        async with engine.connect() as conn:
            return (await conn.execute(text("SELECT clock_timestamp()"))).scalar_one()
    finally:
        await engine.dispose()


async def _usage_since(since: Any) -> list[dict[str, Any]]:
    from sqlalchemy import text

    engine = _superuser_engine()
    try:
        async with engine.connect() as conn:
            rows = (await conn.execute(text(
                "SELECT purpose, outcome, prompt_tokens, completion_tokens, estimated, latency_ms "
                "FROM app.llm_usage_events WHERE created_at >= :t ORDER BY created_at"), {"t": since})).mappings().all()
    finally:
        await engine.dispose()
    return [dict(r) for r in rows]


async def _ensure_scratch_students(state: Mapping[str, str], n: int) -> list[str]:
    """n scratch students (active, student role, enrolled in the class) in the SCRATCH database, made once and reused.
    Each one has its own hourly allowance of new conversations. They get no usable password: tokens are minted here."""
    import secrets

    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.core.security import hash_password
    from app.db.models.academic import Enrollment
    from app.db.models.rbac import Role, UserRole
    from app.db.models.user import User

    tenant, klass = uuid.UUID(state["tenant"]), uuid.UUID(state["class"])
    engine = _superuser_engine()
    ids: list[str] = []
    try:
        async with AsyncSession(engine) as session, session.begin():
            role_id = (await session.execute(select(Role.id).where(Role.tenant_id == tenant, Role.name == "student"))).scalar_one()
            for email in p.scratch_student_emails(n):
                user = (await session.execute(select(User).where(User.tenant_id == tenant, User.email == email))).scalar_one_or_none()
                if user is None:
                    user = User(tenant_id=tenant, email=email, full_name="Eval Student (scratch)",
                                password_hash=hash_password(secrets.token_urlsafe(24)), is_admin=False, status="active")
                    session.add(user)
                    await session.flush()
                    session.add(UserRole(tenant_id=tenant, user_id=user.id, role_id=role_id))
                    session.add(Enrollment(tenant_id=tenant, user_id=user.id, class_id=klass))
                ids.append(str(user.id))
    finally:
        await engine.dispose()
    return ids


async def phase_answers(args: argparse.Namespace) -> None:
    from app.core.config import settings
    from app.llm.policy import check_llm_policy
    from app.scripts.chat_e2e import read_stream
    from app.scripts.llm_run import effort_line

    out = Path(args.out)
    state = _read_state(out)
    questions = {q.id: q for q in p.read_question_file(Path(args.questions))}
    ids = [i.strip() for i in args.ids.split(",") if i.strip()]
    unknown = [i for i in ids if i not in questions]
    if not ids or unknown:
        raise Refused(f"--ids must name questions of the file (unknown: {unknown})")
    chosen = [questions[i] for i in ids][: args.limit]
    if not settings.CHAT_RAG_ENABLED:
        raise Refused("CHAT_RAG_ENABLED is off in the current settings; nothing to measure")
    check_llm_policy(settings)  # the app's own start-up check
    say(effort_line(settings))
    say(f"prompt variant: {args.prompt_variant}")
    say(f"answer chain: {', '.join(settings.llm_answer_chain)}; CHAT_MAX_OUTPUT_TOKENS {settings.CHAT_MAX_OUTPUT_TOKENS}; "
        f"CHAT_CONTEXT_MAX_TOKENS {settings.CHAT_CONTEXT_MAX_TOKENS}; {len(chosen)} questions, {args.spacing:.0f} s apart")
    if not args.yes:
        say("nothing sent (pass --yes)")
        return
    budget = p.CallBudget(max_calls=args.max_calls, min_spacing_s=args.spacing)
    students = await _ensure_scratch_students(state, args.scratch_students) if args.scratch_students else [state["student"]]
    say(f"students: {len(students)} ({'scratch' if args.scratch_students else 'the seeded one'}); "
        f"question {len(chosen)} over them in turn")
    rows: list[dict[str, Any]] = []
    answers_path = out / answers_file_name(args.prompt_variant)
    with eval_prompt_variants.applied(args.prompt_variant):
        async with _client() as client:
            for q in chosen:
                budget.check_can_call()
                wait = budget.wait_before_next(now=time.monotonic())
                if wait:
                    await asyncio.sleep(wait)
                # a fresh access token per question (they are short-lived); the questions take the students in turn
                student = _headers({**state, "student": p.student_for(len(rows), students)}, "student", is_admin=False)
                r = await client.post("/api/v1/chat/conversations", headers=student, json={"class_id": state["class"], "subject_id": state["subject"]})
                if r.status_code != 201:
                    reason = p.abort_reason(r.status_code, None, [])
                    raise Refused(f"conversation for {q.id} answered {r.status_code}" + (f" ({reason})" if reason else ""))
                conv = r.json()["id"]
                since = await _db_now()
                started = time.monotonic()
                async with client.stream("POST", f"/api/v1/chat/conversations/{conv}/messages", headers=student,
                                         json={"content": q.question, "client_request_id": str(uuid.uuid4())}) as resp:
                    status = resp.status_code
                    if status == 200:
                        result = await read_stream(resp.aiter_lines(), clock=time.monotonic, started=started)
                    else:
                        await resp.aread()
                        result = None
                usage = await _usage_since(since)
                budget.record(now=time.monotonic(), calls=len(usage))
                budget.finished(now=time.monotonic())
                text_ = result.text if result else ""
                style = p.answer_style(text_)
                row = {
                    "id": q.id, "doc": q.doc, "lang": q.lang, "question": q.question, "status": status,
                    "outcome": result.outcome if result else None, "error_code": result.error_code if result else None,
                    "replaced": result.replaced if result else None, "citations": len(result.citations) if result else 0,
                    "prompt_tokens": result.prompt_tokens if result else 0, "completion_tokens": result.completion_tokens if result else 0,
                    "visible_tokens_estimate": _estimate(text_), "words": style.words, "bullets": style.bullet_items,
                    "numbered": style.numbered_items, "code_blocks": style.code_blocks, "labels": style.label_count,
                    "calls": len(usage), "usage_outcomes": [u["outcome"] for u in usage], "total_ms": result.total_ms if result else None,
                    "prompt_variant": args.prompt_variant,
                    "distinct_labels": p.distinct_labels(text_), "format_violations": p.format_violations(text_),
                    "uncited_sentences": p.uncited_sentences(text_), "mostly_devanagari": p.mostly_devanagari(text_),
                    "cited": [{"label": c.label, "title": c.document_title, "page": c.page_start, "heading": c.heading_path,
                               "snippet": c.snippet} for c in (result.citations if result else [])],
                    "text": text_,
                }
                rows.append(row)
                with answers_path.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(row, ensure_ascii=False) + "\n")
                say(f"{q.id}: {row['outcome']} words {row['words']} list {'yes' if style.has_list else 'no'} "
                    f"cites {row['citations']} tokens {row['prompt_tokens']}+{row['completion_tokens']} "
                    f"(visible ~{row['visible_tokens_estimate']}) calls {row['calls']}")
                if args.show_text:
                    say("    " + p.preview(text_))
                reason = p.abort_reason(status, row["error_code"], row["usage_outcomes"])
                if reason:
                    raise Refused(f"stopped after {q.id}: {reason}")
    say(f"provider calls used: {budget.used} of {budget.max_calls}; answers: {answers_path}")


def answers_file_name(variant: str) -> str:
    """v1 keeps the 6c-1 file name; every other variant has its own file."""
    return "answers.jsonl" if variant == eval_prompt_variants.DEFAULT_VARIANT else f"answers_{variant}.jsonl"


# ── entry point ─────────────────────────────────────────────────────────────────────────────────────


async def _child_main(args: argparse.Namespace) -> None:
    _child_guard(args)
    phases = {"upload": phase_upload, "worker": phase_worker, "publish": phase_publish, "retrieval": phase_retrieval, "answers": phase_answers}
    try:
        await phases[args.phase](args)
    finally:
        from app.db.engine import engine, platform_engine

        await engine.dispose()
        await platform_engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.command == "_child":
            asyncio.run(_child_main(args))
            return 0
        plan = preflight(args, os.environ)
        return run_parent(plan)
    except Refused as exc:
        say(f"refused: {exc}", error=True)
        return 2


if __name__ == "__main__":
    sys.exit(main())
