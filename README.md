# RAG Platform for Colleges

A white-label, multi-tenant chatbot platform for colleges. Each college is a tenant with its own branding, classes, subjects and users. Roles: student, teacher, tenant admin and platform admin.

Teachers upload class material. Students ask questions about their own class material and get a short answer with citations, or an honest "not found in your class material". Students only ever see material of the classes they are enrolled in.

---

## Status

| Phase | What | State |
|---|---|---|
| 1-3 | Tenants, row-level security, auth, roles, classes and subjects, branding | Done |
| 4 | Timetables, import wizard, "next lecture" | Done |
| 5 | Document upload, sandboxed parsing, chunking, embedding, retrieval, teacher and admin screens | Done |
| 6a | Chat backend: router, retrieval, LLM chain, citations, history, limits | Done |
| 6b | Student chat frontend, tested against a mock API and recorded real streams | Done |
| 6c | Retrieval and answer-quality measurements on sample documents | Done, no change adopted |
| 7-10 | Guardrails and evaluation, Redis hardening, production readiness, extras | Not started (`docs/implementation_plan.md`) |

**Phase 6 code is complete.** It has not been shown to real students. Still open and not code: the owner checks (real phone, Marathi label review, `pg_dump` backup), the real-backend manual check, and the pilot gates (Q1, Q2, Q4, Q5, Q9). The full list is the "PHASE 6 EXIT CHECKLIST" in [docs/phase6-plan.md](docs/phase6-plan.md#phase-6b-complete-2026-12-07). The browser-test workflow was written but had not yet run on GitHub when that checklist was written (B207).

---

## Architecture

```mermaid
flowchart LR
  B[Browser] --> F[React app]
  F -->|/api, SSE stream| A[FastAPI]
  A --> P[(PostgreSQL 16 + pgvector<br/>row-level security)]
  A --> R[(Redis)]
  W[Ingestion worker] --> P
  W --> R
  A --> L[LLM provider chain]
```

- **Tenant isolation.** The tenant comes from the host name (`acme.localhost` is the tenant `acme`). Every tenant table has `tenant_id` and forced row-level security, and the API connects as a role that cannot bypass it. A query without tenant context returns no rows. Details: `docs/adr/001-tenant-isolation.md`.
- **Authorization.** Default deny. A student or teacher who asks for a class they may not see gets the same generic 404 as for a class that does not exist.
- **Ingestion.** An upload is stored privately and queued in Postgres. The worker parses it in a sandboxed child process, chunks it, embeds it with multilingual-e5-small (ONNX, runs locally) and indexes it. A finished version is published by hand (auto-publish is off by default).
- **Retrieval.** Vector search only, inside the student's class and subject scope. A calibrated similarity threshold (default 0.84) decides if anything is good enough. If nothing passes, no model is called and the student gets the fixed "not found" answer.
- **Answers.** The model must start with a verdict line that the server checks. Citations are built by the server, never trusted from the model, and an answer with no valid citation is withdrawn ("no valid citation, no answer"). Answers stream to the browser as server-sent events.
- **LLM.** Groq, OpenRouter and Gemini adapters (plain `httpx`, no vendor SDKs) behind one chain with retries, a circuit breaker and token budgets.

---

## Tech stack

Versions are the ones pinned or required in `backend/pyproject.toml`, `frontend/package.json` and the compose and CI files.

| Part | Technology |
|---|---|
| Backend | Python 3.12 (CI; `>=3.11` in pyproject), FastAPI `>=0.115`, SQLAlchemy `>=2.0.36` async, asyncpg, Alembic `>=1.14`, Pydantic `>=2.10`, argon2, structlog |
| Database | `pgvector/pgvector:0.8.7-pg16-bookworm` (PostgreSQL 16) |
| Cache and limits | Redis 7 (`redis:7-alpine`) |
| Mail in dev | Mailpit |
| Embeddings | multilingual-e5-small through `onnxruntime==1.32.0`, `tokenizers==0.23.3`, `numpy==2.5.5` (no torch) |
| Document parsers (pinned) | `pypdfium2==5.15.2`, `python-docx==1.2.0`, `python-pptx==1.0.2`, `lxml==6.1.3`, `pillow==13.0.0` |
| Frontend | React `^18.3.1`, Vite `^5.4.11`, TypeScript `^5.7.2`, Tailwind `^3.4.16`, TanStack Query `^5.62.0`, React Router `^6.28.0`, Zod `^3.24.1`, Temml `0.14.0` |
| Frontend tests | Node test runner, Vitest `^2.1.9`, Playwright `1.65.2`, axe-core |
| CI | GitHub Actions, Python 3.12, Node 22 |

---

## Quick start

Prerequisites: Docker with Compose, Python 3.12, Node.js 22, about 2 GB of free memory for the worker, and about 490 MB of disk for the embedding model.

**1. Env files.** Copy the examples, then fill in the values yourself (names only here, never commit the copies):

```bash
cp .env.example .env                    # read by docker compose; it needs SECRET_KEY and PLATFORM_SECRET_KEY
cp backend/.env.example backend/.env    # read by the API, the worker and the scripts
cp frontend/.env.example frontend/.env  # optional: only VITE_API_URL, the default /api/v1 is fine
```

**2. Postgres, Redis and Mailpit.** Start only these three. The compose file also has an `api` service that publishes port 8000 and clashes with a local `uvicorn` on the same port.

```bash
docker compose up -d postgres redis mailpit
```

**3. Python environment and database** (from `backend/`):

```bash
cd backend
python -m venv .venv
.venv\Scripts\activate            # Windows. Linux/macOS: source .venv/bin/activate
pip install ".[dev]"              # includes the parser and embedding extras
alembic upgrade head              # creates the schema (migrations 0001 to 0014)
python -m app.scripts.seed        # demo tenants and users, see "Demo accounts"
python -m app.scripts.fetch_model e5-small --out ./models   # once, ~490 MB, the only step that downloads the model
```

Then set `EMBEDDING_MODEL_DIR=./models` and `EMBEDDING_MODEL_ID=e5-small` in `backend/.env`.

**4. API** (from `backend/`):

```bash
uvicorn app.main:app --reload --port 8000    # /health, and /docs in development
```

**5. Ingestion worker** (second terminal, from `backend/`):

```bash
python -m app.workers.ingest
```

Uploaded documents stay **"Waiting"** until this worker runs. It checks its settings and the model files at start and exits with code 2, naming what is missing. It needs about 1.5 GB while a document is embedded.

**6. Frontend** (third terminal, from `frontend/`):

```bash
cd frontend
npm ci
npm run dev
```

**7. Chat (optional).** Chat is off by default (`CHAT_RAG_ENABLED=false`). To try it, set `CHAT_RAG_ENABLED`, `LLM_ANSWER_CHAIN` and a provider key (`GROQ_API_KEY`) in `backend/.env`, then follow the runbook [docs/dev-e2e-chat.md](docs/dev-e2e-chat.md). Use sample data only.

### Where things listen

| Service | Address |
|---|---|
| Frontend (Vite) | `http://localhost:5173` (tenant by host, for example `http://acme.localhost:5173`; `?tenant=<slug>` also works in development) |
| API | `http://localhost:8000` |
| PostgreSQL | `localhost:5433` |
| Redis | `localhost:6379` |
| Mailpit | SMTP `1025`, web UI `http://localhost:8025` |
| Browser-test mock API and its Vite server | `8199` and `5199` (only while `npm run test:e2e` runs) |

### Demo accounts

`python -m app.scripts.seed` creates two made-up tenants, `acme` and `default`, and one user per role in each. The seed resets their passwords to dev values: read them in the docstring at the top of `backend/app/scripts/seed.py`. They are for local use only.

| Role | Example (tenant `acme`) | Lands on |
|---|---|---|
| Student | `student@acme.edu` | `/chat` |
| Teacher | `teacher@acme.edu` | `/teacher/dashboard` |
| Tenant admin | `admin@acme.edu` | `/admin` |
| Platform admin | created by the seed | `/platform/login` |

For a real platform admin use `python -m app.scripts.create_superadmin --email "<your address>"`.

---

## Running the tests

Backend, from `backend/`. pytest only ever uses the `ragplatform_test` database. Run `python -m app.scripts.prepare_test_db` once first (it migrates the test database; `--reset` drops and recreates it).

| Command | Covers |
|---|---|
| `python -m app.scripts.run_tests fast` | Tests that need no Postgres, Redis or child process; works with Docker stopped |
| `python -m app.scripts.run_tests gate` | `fast` plus the security tests (isolation, authorization, hostile input, sandbox). Run it before reporting work. `--touched` adds the tests of changed modules |
| `python -m app.scripts.run_tests full` | Everything. About 22 minutes on a Windows machine; this is what CI runs (as plain `pytest`) |
| `ruff check .` and `mypy app` | Lint and strict typing (both in CI) |

Tests are hermetic for chat and LLM settings: a test run ignores the chat, provider-key and model-chain values in your `backend/.env`. One process at a time; the runner uses a lock file. Test files need an entry in `backend/tests/tier_map.py`.

Frontend, from `frontend/`:

| Command | Covers |
|---|---|
| `npm test` | Node tests from an explicit list in `package.json` (add new test files there) |
| `npm run test:components` | Vitest component tests |
| `npm run test:e2e:smoke` | The 19 `@smoke` browser tests against a local mock API (about a minute) |
| `npm run test:e2e` | The full browser suite, desktop and phone, mock API; slow (13 to 30 minutes, B210) |
| `npm run e2e` | Older Playwright smoke tests against the real backend and seeded data; manual |
| `npm run lint` | ESLint plus the style guard (`check:styles`) |
| `npm run typecheck`, `npm run build` | `tsc --noEmit`, and `tsc` plus the Vite build |

Browser tests need `npx playwright install chromium` once.

**CI.** `.github/workflows/ci.yml` (push to main and pull requests) has two jobs: "Backend Lint, Typecheck & Tests" (pip-audit, ruff, mypy, migrations, pytest) and "Frontend Typecheck & Build" (lint, `npm test`, components, typecheck, build). `.github/workflows/frontend-e2e.yml` runs "Frontend E2E Smoke (Chromium)" on every push to main and pull request, and "Frontend E2E Full (Chromium)" nightly at 02:17 UTC and by hand.

---

## Folder map

| Path | What |
|---|---|
| `backend/app/api/v1/` | Routers (auth, academic, timetable, documents, chat, admin, platform) |
| `backend/app/services/` | Business logic: retrieval, chat turn, prompt, citations, document pipeline |
| `backend/app/core/` | Config, tenant database sessions, authorization, upload security, sandbox |
| `backend/app/db/` | SQLAlchemy models |
| `backend/app/llm/` | Provider adapters, chain, breaker, token windows |
| `backend/app/ml/` | Embedder, pinned model loader and `models.lock.json` |
| `backend/app/workers/` | Ingestion worker, queue, sweeper |
| `backend/app/scripts/` | Seed, test runner, model download, evaluation and dev tools |
| `backend/alembic/versions/` | Migrations 0001 to 0014 |
| `backend/tests/` | Backend tests (`tier_map.py` assigns the tiers) |
| `frontend/src/features/` | One folder per feature: auth, admin, teacher, student, timetable, documents, chat, branding, settings, platform |
| `frontend/e2e/`, `frontend/scripts/`, `frontend/dev-config/` | Browser tests and mock API, dev tools, dev-server settings |
| `infra/postgres/init.sql` | Creates the databases, extensions and database roles |
| `docs/` | Plans, backlog, runbooks, API contracts (`docs/api/`), decisions (`docs/adr/`) |

---

## Safety and privacy rules

- **No real student data through the free-tier LLM account.** Not until zero data retention is confirmed with the provider and the institution has consented. `LLM_ZDR_CONFIRMED` stays `false` until then. Use the demo accounts and sample documents.
- **Never run experiments, migrations or tests against the dev database** (`ragplatform`) from automated tools. Use `ragplatform_test`.
- **Never use `docker compose down -v` or a volume prune.** They delete the local databases.
- **Never commit** `.env` files, keys, raw stream recordings or generated question files. Only scrubbed fixtures are committed (`frontend/src/features/chat/__tests__/fixtures/real/`). Real documents for benchmarks stay outside the repository.
- **No chat text in logs or in the browser.** The chat code logs no question or answer text. The UI keeps no chat text in browser storage (only the language code `chat_ui_language`).
- **No retention promise in the UI.** How long chats are kept is an open decision (B156), so no screen says anything about it.
- Every tenant table needs `tenant_id`, forced row-level security and coverage in `backend/tests/test_isolation.py`. Every fix gets a regression test.

---

## Known limits and open decisions

No promises: these are recorded in [docs/backlog.md](docs/backlog.md).

- **Groq free plan.** About 3 answered questions a minute for the whole platform (B114). The pilot needs a decision on a paid tier.
- **Answer length follows the source length.** Short slides give short answers. A longer prompt style added claims the sources do not hold and was not adopted (B183, B188).
- **Marathi threshold.** Marathi scores are lower than English. The Marathi question sets are too small, and a native reviewer is needed before any separate threshold (B177, B184).
- **Retention.** Not decided (B156). The server can keep chats or delete them per tenant setting, and the UI promises nothing.
- **Per-organisation settings.** The chat language is stored per browser only. Tenant and account settings are planned if wanted after the pilot (B174, B119).
- **Class list for two roles (B189).** A user who has both the teacher and the student role gets only the teacher classes from `/me/classes`. Needs a backend decision.
- **Unexplained stall and `internal_error` (B197).** Seen once during a recording session, not reproduced. If it recurs, capture the API traceback at once.
- **Slow full browser suite (B210).** It takes 13 to 30 minutes and can fail on a loaded machine.

---

## Operations notes

Deployment, worker and embedding-model notes are in [docs/operations.md](docs/operations.md). The short version:

- **Reverse proxy.** Keep the `Host` header (the tenant comes from it), set `TRUST_PROXY=true` behind a proxy, cap upload bodies at the proxy too, and do not buffer or compress chat streams (read timeout above 70 s). The proxy checklist and a check script are in [frontend/README.md](frontend/README.md).
- **Secrets.** `SECRET_KEY` and `PLATFORM_SECRET_KEY` must differ and be at least 32 characters outside development. Inject secrets at runtime; no `.env` file in an image.
- **Migrations** run before the web workers start: `alembic upgrade head`.
- **Worker deployment requirements.** Run the worker in a container as a non-root user without outbound network (except Postgres and Redis). Details in [docs/operations.md](docs/operations.md#worker-deployment-requirements).
- **Parser dependencies and `pip-audit`.** The libraries that parse untrusted files are pinned exactly. `pip-audit` cannot see PDFium vulnerabilities, so review the pinned `pypdfium2` version on each release.
- **Embedding model.** The model files are downloaded by one operator command and verified by size and sha256 at every start. Nothing else touches the network for it. See [docs/operations.md](docs/operations.md#embedding-model-operator-steps-step-5c-1).

---

## Documentation index

| Document | What |
|---|---|
| [docs/phase6-plan.md](docs/phase6-plan.md) | Phase 6 plan, build records and the exit checklist |
| [docs/backlog.md](docs/backlog.md) | Open and closed items, B-numbers |
| [docs/dev-e2e-chat.md](docs/dev-e2e-chat.md) | Runbook: end-to-end chat check, phone checks, browser flows |
| [frontend/README.md](frontend/README.md) | Frontend commands, env variables, rules, SSE behind a proxy |
| [docs/operations.md](docs/operations.md) | Deployment, worker and embedding-model notes |
| [docs/implementation_plan.md](docs/implementation_plan.md) | The overall phase plan |
| `docs/api/` | API contracts for phases 4, 5 and 6 |
| `docs/adr/` | Decisions: tenant isolation, vector store, auth model, Postgres job queue |
