"""
Step 6c-1: the command (app/scripts/eval_corpus.py) refuses to start, before any database, Redis or child
process is touched, without a test database name, without EVAL_DOCS_DIR, when the dev database is named, when
the output folder is inside the repository, and outside development. The fast tier makes any connection or
process start in these tests fail loudly, so "refused before anything ran" is enforced, not just asserted.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.scripts import eval_corpus
from app.scripts import eval_corpus_pure as p


@pytest.fixture
def docs(tmp_path: Path) -> Path:
    folder = tmp_path / "docs"
    folder.mkdir()
    for name in p.EXPECTED_DOCS:
        (folder / name).write_bytes(b"x")
    return folder


@pytest.fixture
def out(tmp_path: Path) -> Path:
    return tmp_path / "out"


def _run(argv: list[str], monkeypatch: pytest.MonkeyPatch, env: dict[str, str]) -> int:
    monkeypatch.delenv(p.DOCS_ENV, raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    return eval_corpus.main(argv)


def test_without_a_database_name_it_refuses(docs: Path, out: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    assert _run(["ingest", "--out", str(out)], monkeypatch, {p.DOCS_ENV: str(docs)}) == 2
    assert "database name" in capsys.readouterr().err
    assert not out.exists()


def test_without_eval_docs_dir_it_refuses(out: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    assert _run(["ingest", "--db-name", p.DEFAULT_DB_NAME, "--out", str(out)], monkeypatch, {}) == 2
    assert f"{p.DOCS_ENV} is not set" in capsys.readouterr().err


@pytest.mark.parametrize("name", ["ragplatform", "ragplatform_test", "rag_eval_6c1"])
def test_the_dev_or_a_non_test_database_is_refused(name: str, docs: Path, out: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    assert _run(["ingest", "--db-name", name, "--out", str(out)], monkeypatch, {p.DOCS_ENV: str(docs)}) == 2
    assert capsys.readouterr().err


def test_the_configured_dev_database_name_is_refused(docs: Path, out: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr(eval_corpus, "configured_urls", lambda: {"DATABASE_URL": "postgresql+asyncpg://u:p@localhost:5433/rag_eval_dev_test"})
    assert _run(["ingest", "--db-name", "rag_eval_dev_test", "--out", str(out)], monkeypatch, {p.DOCS_ENV: str(docs)}) == 2
    assert "configured" in capsys.readouterr().err


def test_an_output_folder_inside_the_repository_is_refused(docs: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    inside = Path(__file__).resolve().parent / "eval_out_must_not_exist"
    assert _run(["ingest", "--db-name", p.DEFAULT_DB_NAME, "--out", str(inside)], monkeypatch, {p.DOCS_ENV: str(docs)}) == 2
    assert "repository" in capsys.readouterr().err
    assert not inside.exists()


def test_outside_development_it_refuses(docs: Path, out: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr(eval_corpus, "environment_name", lambda: "production")
    assert _run(["ingest", "--db-name", p.DEFAULT_DB_NAME, "--out", str(out)], monkeypatch, {p.DOCS_ENV: str(docs)}) == 2
    assert "development" in capsys.readouterr().err


def test_the_llm_sample_is_refused_above_twelve_questions_or_below_25_seconds(docs: Path, out: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    base = ["answers", "--db-name", p.DEFAULT_DB_NAME, "--out", str(out), "--questions", str(out / "q.json")]
    assert _run([*base, "--limit", "13", "--yes"], monkeypatch, {p.DOCS_ENV: str(docs)}) == 2
    assert "12" in capsys.readouterr().err
    assert _run([*base, "--limit", "5", "--spacing", "10", "--yes"], monkeypatch, {p.DOCS_ENV: str(docs)}) == 2
    assert "25" in capsys.readouterr().err


def test_the_child_refuses_settings_that_name_another_database(monkeypatch: pytest.MonkeyPatch) -> None:
    urls = p.eval_urls({"DATABASE_URL": "postgresql+asyncpg://u:p@localhost:5433/ragplatform"}, p.DEFAULT_DB_NAME)
    urls["WORKER_DATABASE_URL"] = "postgresql+asyncpg://u:p@localhost:5433/ragplatform"
    with pytest.raises(eval_corpus.Refused) as err:
        eval_corpus.check_child_settings(urls, p.DEFAULT_DB_NAME, "development")
    assert "WORKER_DATABASE_URL" in str(err.value)


# ── regressions found in the first real run (6c-1) ──────────────────────────────────────────────────


def test_the_in_process_host_resolves_to_the_seeded_tenant() -> None:
    """The first run used http://eval.localhost: the tenant middleware read "eval" from the Host and every upload
    answered 403. The Host must be <tenant slug>.localhost, the dev way of naming the tenant."""
    from urllib.parse import urlsplit

    assert urlsplit(eval_corpus.HOST).hostname == f"{eval_corpus.TENANT_SLUG}.localhost"


def test_a_fresh_student_token_is_minted_for_every_question() -> None:
    """The first real run minted one token before the loop; the third question got 401 once it had expired."""
    import ast
    import inspect
    import textwrap

    tree = ast.parse(textwrap.dedent(inspect.getsource(eval_corpus.phase_answers)))
    loops = [n for n in ast.walk(tree) if isinstance(n, ast.AsyncFor | ast.For) and ast.unparse(n.iter) == "chosen"]
    assert len(loops) == 1

    def header_calls(nodes: list[ast.AST]) -> int:
        return sum(
            1 for node in nodes for n in ast.walk(node)
            if isinstance(n, ast.Call) and ast.unparse(n.func) == "_headers" and "'student'" in ast.unparse(n)
        )

    assert header_calls(list(loops[0].body)) == 1
    assert header_calls([tree]) == 1  # and nowhere outside the loop
