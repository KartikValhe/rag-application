# Operations notes

Deployment, worker and embedding-model notes for operators. They were moved here unchanged from the root `README.md` (which is now a short overview); only the link paths were adjusted. Source code comments that say "README, Worker deployment requirements" or "README, Embedding model" mean the sections of this file. Start with the root [README.md](../README.md).

## Deployment notes

When deploying to staging or production environments, observe the following mandatory operational requirements:

1. **Reverse Proxy & Load Balancer Trust (`TRUST_PROXY`):**
   - When deploying behind a reverse proxy, CDN, or load balancer (e.g. AWS ALB, Cloudflare, NGINX), set `TRUST_PROXY=true` in the environment so that client IP addresses are accurately extracted from `X-Forwarded-For`. Chat answers are long event streams: the proxy must not buffer or compress them and needs a read timeout above 70 seconds (checklist and a check script in [`frontend/README.md`](../frontend/README.md)).
   - In direct or local development setups, leave `TRUST_PROXY=false` (default) to avoid IP address spoofing in audit logs and throttle counters.

2. **Host Header Preservation (Mandatory for Multi-Tenancy):**
   - The production reverse proxy (NGINX, Caddy, Cloudflare, AWS ALB) **MUST PRESERVE** the original incoming `Host` header (e.g. `proxy_set_header Host $host;` or `X-Forwarded-Host`) when forwarding requests to the FastAPI backend.
   - The backend resolves tenant identity from the Host header (e.g. `{slug}.yourdomain.edu`). Overwriting `Host` with `localhost` or an upstream internal IP will cause tenant routing to default to the fallback tenant.

2. **Secrets Management:**
   - Never commit or store production secrets in `.env` files or repository configs.
   - All secrets (`SECRET_KEY`, `PLATFORM_SECRET_KEY`, `PLATFORM_DATABASE_URL`, `DATABASE_URL`, `REDIS_PASSWORD`) must be injected at runtime via a dedicated secrets manager (e.g., AWS Secrets Manager, GCP Secret Manager, or HashiCorp Vault).
   - In non-development environments (`ENVIRONMENT!=development`), the backend enforces that `SECRET_KEY` and `PLATFORM_SECRET_KEY` differ and are >= 32 characters, and `REDIS_PASSWORD` (or authenticated `rediss://` URL) is strictly required.

3. **Database Migrations:**
   - Execute database migrations on deploy before starting web workers:
     ```bash
     alembic upgrade head
     ```
   - Migration `0003_refresh_token_revoked_at` must run to establish the `revoked_at` column required for refresh-token theft detection and grace periods.

4. **Superadmin Account Provisioning:**
   - Initial superadmin credentials are not seeded automatically in production.
   - Run the dedicated CLI command once per environment to provision the platform superadmin:
     ```bash
     python -m app.scripts.create_superadmin --email "superadmin@yourdomain.com"
     ```
   - Passwords must meet the strong password policy (at least 12 characters, uppercase, lowercase, digit, and special symbol).

5. **Timetable Import Sandbox & Limits:**
   - Every file parse runs in a fresh subprocess (`python -m app.services.timetable_parse_child`) with a minimal environment (no `DATABASE_URL`, `SECRET_KEY`, `PLATFORM_SECRET_KEY`, `REDIS_*` or other secrets), an empty temporary working directory, input over stdin and a JSON result over stdout (capped at 5 MB). A hard 10 s timeout kills the whole process tree.
   - **CI install:** CI deliberately uses a non-editable install (`pip install ".[dev]"`) because it matches production.
   - **Import path:** the child's import path comes from where the child module lives, not from the parent's environment.
   - **Linux:** the child also applies `RLIMIT_AS` (~1 GB) and `RLIMIT_CPU` (15 s).
   - **Windows (development only):** rlimits are not available and are skipped. The other protections (clean environment, temp directory, stdin/stdout, output cap, timeout, tree kill) still apply.
   - **Production:** run the API/worker as a **non-root user** in a **container without outbound network access**. The subprocess sandbox does not restrict network or filesystem access by itself.
   - Concurrency caps and rate limits use an atomic Redis slot manager. Slots expire on their own if a worker dies. If Redis is unreachable and `ENVIRONMENT` is not `development`, imports fail closed with HTTP 503; in `development` an in-memory fallback is used and a loud error is logged.

6. **Timetable Permission Model (intentional design):**
   - A teacher who holds class-level `timetable:manage` (assigned to the class) controls the **whole class draft**, not just their own subjects. The class timetable is one shared draft.
   - Teacher double-booking and room clashes are not blocked while editing. They are reported by the pre-publish conflict check and must be acknowledged with the `confirm_conflicts` flag at publish time.
   - Teacher email addresses in pickers, templates and import previews are shown to tenant admins only; other callers see names. Import matching works by email or exact full name for everyone.
   - The tenant timezone endpoints require the dedicated `settings:manage` permission (tenant_admin only by default). The change and its audit event are one transaction.

7. **Upload Body Limits (Reverse Proxy Must Cap Too):**
   - The API rejects oversized requests with HTTP 413 (`BodyLimitMiddleware`; limits in a registry keyed by method + path regex in `app/core/body_limit.py`). Upload routes (branding, CSV imports, timetable import) are limited to 2 MB + 64 KB and 5 parts. Only `POST /api/v1/documents` and `POST /api/v1/documents/{uuid}/versions` get the document ceiling, 50 MB + 64 KB and 6 parts (the tenant's own, lower file limit is enforced by the route); every other request under `/api/v1/documents` is limited to 64 KB. Bytes are counted as they arrive, so a body longer than its `Content-Length` is cut off.
   - **Before any body is read** the middleware refuses a repeated `Content-Type` or `Content-Length` (400, every route), a malformed `Content-Length` (400), and on upload routes a missing or invalid Bearer token (401), a non-multipart body (415), a missing `Content-Length` (411, so chunked uploads are refused) and more than 4 uploads in flight per client IP (429 with `Retry-After`; Redis down outside development gives 503). The per-IP cap uses the same client IP as the throttles, so set `TRUST_PROXY` correctly behind a proxy, or every user shares the proxy's IP. The proxy must pass `Content-Length` through and must not merge or duplicate `Content-Type`/`Content-Length` headers.
   - The application can only stop reading after the bytes reach it. The **reverse proxy / load balancer MUST also cap the request body** (e.g. NGINX `client_max_body_size 3m;`, Caddy `request_body { max_size 3MB }`, AWS ALB/WAF body limits) and use short body-read timeouts.
   - Upload errors return fixed messages with stable error codes. Details (exception class only, never file names, content or filesystem paths) go to the server log.
   - **PDF scan is best effort (one rule for timetable imports and documents).** PDFs are rejected if their raw bytes contain `/JavaScript`, `/JS`, `/Launch`, `/EmbeddedFile`, `/RichMedia` or `/XFA` (after decoding `#xx` name escapes, so `/J#61vaScript` is caught), or exceed 20,000 objects or the page cap (timetable 100, documents 200 by default). `/OpenAction` and `/AA` are allowed: they only name actions and nothing here renders or executes a PDF. **The byte scan only sees uncompressed names**: a name inside a compressed object stream is invisible to it, so the real protection is the sandboxed, time- and memory-limited parser subprocess above, not the scan.
  - **Document store (private).** Original document uploads go to a separate private store (`DOCUMENT_STORE_DIR`, default `document_store/`; it must not be inside or contain `UPLOAD_DIR`, the public branding directory). Keys are `t/{tenant_id}/d/{random hex}`, there is no URL method and no route serves the directory; downloads are streamed through an authenticated route. Back up and protect this directory like the database. Supabase Storage replaces the local backend later behind the same interface.
   - OpenXML relationships: only plain hyperlink relationships (`.../relationships/hyperlink`) may use `TargetMode="External"`; they are never followed or fetched. Every other external target (oleObject, attachedTemplate, externalLink, frame, external images or media) is rejected.
   - OpenXML files (xlsx, docx, pptx) are typed by content (`xl/workbook.xml`, `word/document.xml`, `ppt/presentation.xml`), must match their extension, and are rejected on any `vbaProject.bin`, `/embeddings/` part, nested ZIP or OLE content, external relationship, or malformed XML.

### Worker deployment requirements

The document ingestion worker parses untrusted files in a child process (`app/core/sandbox.py`). The child has a clean environment, an empty working directory, a time limit and (Linux) memory, CPU and parent-death limits, **but it runs as the same user as the worker and the operating system gives it no filesystem or network confinement of its own.** In production the worker therefore MUST run like this:

- **In a container, as a non-root user** (root can read every `/proc` file). Both the worker and its child set `PR_SET_DUMPABLE` to 0 at startup (Linux), so the child cannot read `/proc/<worker pid>/environ`, where the database URLs and `SECRET_KEY` live.
- **Secrets from environment variables or a secret manager, and NO `.env` file inside the image** (add it to `.dockerignore`). Nothing a parser exploit could read should be in the image.
- **The child must not be able to read the backend source or other data it does not need:** install the package into site-packages (non-editable wheel; the child's import path then holds no backend folder), use a read-only root filesystem and mount only what is needed (the document store directory, a scratch directory). The child is the same user, so it can still read what the worker reads (including every tenant's stored files) until it runs as a separate user or in its own container (backlog B44).
- **Memory, CPU and process limits from the container (cgroup)**: `--memory`, `--cpus`, `--pids-limit`. The child's `RLIMIT_AS`/`RLIMIT_CPU` are only a second layer, and Linux only.
- **No outbound network for the worker** except PostgreSQL, Redis and (later) object storage.

**Windows and macOS have none of these protections** (no non-dumpable flag, no rlimits, no parent-death signal, no container). Use them for development only.

### Parser dependencies, and what `pip-audit` cannot see

The libraries that parse untrusted files are **pinned to exact versions** in `backend/pyproject.toml`: `pypdfium2`, `python-docx`, `lxml`, `Pillow` (base dependencies, because the API image also runs the timetable import children and validates branding images) and `python-pptx` (document parser only). The `parser` extra lists the full set the sandboxed document parser needs (`pip install ".[parser]"`; `".[dev]"` includes it). The API **process** never imports `pypdfium2`, `python-docx`, `python-pptx` or `lxml` (`tests/test_review_5b3_deps.py` imports the app with them blocked, and again without the blocker).

**`pip-audit` cannot see PDFium CVEs.** `pypdfium2` wheels bundle a compiled PDFium; the PyPI advisory database that `pip-audit` reads does not list PDFium's own vulnerabilities (they are published as Chromium/PDFium security fixes). A clean `pip-audit` therefore says nothing about the bundled PDFium. **Review the pinned `pypdfium2` version on each release**: check which PDFium build the wheel contains and whether a newer wheel carries security fixes, then bump the pin together with the test run.

### Embedding model (operator steps; step 5c-1)

The embedder (`backend/app/ml/`, design A1) runs **multilingual-e5-small** locally through ONNX Runtime: no torch, no `transformers`, no `huggingface_hub`, and no student or document text leaves the system. The model files are **never downloaded by the API, the worker or the tests**. Exactly one operator command downloads them, and everything else reads verified local files.

The pinned model (repository, commit, file names, sizes and sha256) is in `backend/app/ml/models.lock.json`; `app/ml/model_keys.py` keeps the key stored in the database. Install the libraries with the `ml` extra (`pip install ".[ml]"`; `".[dev]"` includes it; the API image needs it only because the API embeds queries lazily).

```bash
# 1. Download and verify (from backend/). About 490 MB. Run it on a build or admin machine, not at runtime.
python -m app.scripts.fetch_model e5-small --out ./models
#    -> ./models/e5-small/onnx/model.onnx and ./models/e5-small/onnx/tokenizer.json
#    HTTPS only, redirects only to huggingface.co and its CDN hosts, size and sha256 checked against the lock file,
#    the file is moved into place only when it matches; on a mismatch the download is deleted and the command exits non-zero.

# 2. Point the app at the directory (settings, see .env.example)
#    EMBEDDING_MODEL_DIR=./models      EMBEDDING_MODEL_ID=e5-small
#    EMBEDDING_BATCH_SIZE=8            EMBEDDING_THREADS=1

# 3. Optional manual checks (not tests, not in CI)
python -m app.scripts.check_onnx_parity     # cosine > 0.999 against a reference on 50 en/hi/mr sentences
python -m app.scripts.bench_embed           # texts/s, tokens/s and peak RSS for batch sizes 1, 8, 16, 32
RUN_REAL_MODEL=1 pytest tests/test_ml_real_model.py   # model-quality checks on the real files (skipped by default)
```

- **At start-up** the loader re-verifies the size and sha256 of every file (a second or two for 470 MB), refuses an extra file, a symlink or an entry marked `UNVERIFIED`, and then loads only the ONNX protobuf and `tokenizer.json`. A missing or changed file stops the service with a clear message. It never opens a network connection.
- **Memory and speed (measured 2026-11-18 on a Windows laptop, real e5-small, `intra_op_num_threads=1`; the peak RSS includes the benchmark process itself):** batch 1: 3.5 texts/s at 1,094 MB; batch **8: 3.2 texts/s at 1,369 MB (the default)**; batch 16: 2.7 texts/s at 1,447 MB; batch 32: 3.0 texts/s at 1,818 MB. A bigger batch is not faster and costs memory. A 300-chunk document takes about 100 s to embed, a 1,000-chunk upload about 5 minutes. The API loads the model lazily on the first query, once per process, so run few API workers (`WEB_CONCURRENCY` 1-2). Plan about 1.5 GB for a worker process while it embeds (the model, the activations and the sandboxed parser child), and keep `EMBEDDING_BATCH_SIZE=8` on a 2 GB host.
- **Production images bake the verified files in** (`COPY` the directory from a build stage that ran `fetch_model`) and run with **no outbound network** for this purpose; keep the directory read-only for the service user. Nothing in the image build or at runtime may call Hugging Face except that one build step.
- **A new or changed model** (for example `bge-m3`, still `UNVERIFIED` in the lock file) is first reviewed with `python -m app.scripts.fetch_model <name> --print-hashes [--file PATH ...]`, which prints the size and sha256 of the files you already have and writes nothing, and then pinned in the lock file by hand in a reviewed change.
- `fetch_model` has no proxy support (`trust_env` is off on purpose, so a `~/.netrc` or proxy variable cannot add credentials). If a redirect to a host outside the allow-list is refused, the host is printed: review it before adding it to `ALLOWED_HOST_SUFFIXES`.

### Running the ingestion worker locally (step 5c-2)

The worker (`python -m app.workers.ingest`, from `backend/`) turns uploaded files into searchable chunks: sandboxed validation and parsing, chunking, embedding and one short indexing transaction, plus the sweeper loop. It **starts only when everything it needs is there**; otherwise it prints what is missing and exits with code 2:

- `WORKER_DATABASE_URL` (a direct or session-mode connection as the `app_worker` role), `REDIS_URL` and `DOCUMENT_STORE_DIR` (the same directory the API uses);
- `EMBEDDING_MODEL_DIR` pointing at the verified model files (`python -m app.scripts.fetch_model e5-small --out ./models`, see above). The loader re-verifies every file's size and sha256 at start-up (a second or two) and loads the model **once**; a missing or changed file stops the start. There is no setting or environment variable that selects a fake model.

```bash
docker compose up -d                      # Postgres, Redis
alembic upgrade head && python -m app.scripts.seed
python -m app.scripts.fetch_model e5-small --out ./models      # once; the only command that uses the network
EMBEDDING_MODEL_DIR=./models python -m app.workers.ingest      # one worker; Ctrl+C finishes or releases the current job
```

- **Memory:** about 1.4-1.5 GB while a job embeds with the default batch size 8 (see the measurements above); the parser child is capped separately (`DOC_PARSE_MEMORY_LIMIT_MB`, Linux only). Do not run it on a host with less than 2 GB.
- **Time:** about 3 texts/s on one thread, so a 300-chunk document takes about 100 s and a 1,000-chunk upload about 5 minutes. The job lease (`INGEST_LEASE_SECONDS`, 180) is renewed every `INGEST_HEARTBEAT_SECONDS` (30) and after every embedding batch, and one attempt may run up to `INGEST_MAX_JOB_SECONDS` (3600), so a long upload does not lose its lease. The blocking model call runs on its own thread, so the heartbeat keeps ticking.
- **Publishing:** a finished version is `ready`. Publish it with `POST /api/v1/documents/{id}/versions/{version_id}/publish` (the previous published version is archived in the same transaction). **Auto-publish is off** (`DOC_AUTO_PUBLISH_ENABLED=false`) until the injection scanner of step 5d exists; do not switch it on before then.
- Production runs the worker in a container as described under "Worker deployment requirements" above.

### Document parser benchmark (manual, real files never committed)

`python -m app.scripts.bench_parse <folder>` (from `backend/`) parses every PDF, DOCX, PPTX, TXT and MD file in a folder exactly as the worker does (same sandboxed child, same parent-side checks) and prints per file: format, pages, characters, script guess, gate result, seconds and peak memory. It needs no database, Redis or settings. Put real syllabus files in `backend/tests/fixtures/real_corpus/`: that folder is in `.gitignore`, and **real documents are never committed** (they may hold personal or copyrighted content). It is not a test and does not run in CI.
