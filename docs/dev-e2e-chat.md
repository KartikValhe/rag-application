# Runbook: end-to-end chat check on the dev stack (step 6a-14)

Owner-run, PowerShell, **sample data only**. It checks the real path once: login → class and subject → conversation → question → retrieval over a published sample document → real Groq model → server-sent stream → citations. The tool is `backend/app/scripts/chat_e2e.py`; the stream it reads is described in `docs/api/phase6.md`.

The agent that wrote this runbook has not run any of it against the dev database or the dev stack. The backup and restore commands of section 1 were rehearsed on the **test** database into a throwaway database (dump 18 MB, restore exit 0, same 34 tables, extensions `citext pgcrypto plpgsql vector`, grants and forced RLS intact); everything else is untried until you run it.

Expected time, start to finish: about 25 minutes the first time (about 5 minutes of it is the question run). The paragraph "Time" at the end of each section says what is waiting.

All commands start from the repository root `D:\Devnectar\rag-application` unless a `cd` says otherwise. Paths with `backend\` are relative to it.

---

## 0. Before you start

- Docker Desktop is running and `docker compose up -d` has started Postgres (`rag-postgres`, port 5433), Redis and Mailpit.
- No pytest, `run_tests`, `chat_report`, `eval_chat` or `llm_smoke` is running or will run until you finish section 7 (they share the Redis keys of the limits, section 8).
- You know the demo passwords of the seeded users (listed in `README.md`, "demo accounts"). The runbook never writes them out and the script reads the student's one from an environment variable.

---

## 1. Back up the dev database (do this first)

```powershell
$backupDir = Join-Path $env:USERPROFILE "rag-backups"      # outside the repo: the dump holds all dev data
New-Item -ItemType Directory -Force $backupDir | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$dump = Join-Path $backupDir "ragplatform-before-chat-$stamp.dump"

docker exec rag-postgres pg_dump -U postgres -Fc -f /tmp/ragplatform-before-chat.dump ragplatform
docker cp rag-postgres:/tmp/ragplatform-before-chat.dump $dump
docker exec rag-postgres rm /tmp/ragplatform-before-chat.dump

Get-Item $dump | Select-Object Name, Length             # a few MB or more, never 0
docker cp $dump rag-postgres:/tmp/check.dump
docker exec rag-postgres pg_restore --list /tmp/check.dump | Select-Object -First 6   # must print "dbname: ragplatform"
docker exec rag-postgres rm /tmp/check.dump
$dump                                                   # remember this path
```

Do not continue if `pg_dump` printed an error or the file is empty.

**Restore later** (this is also the rollback of section 9; it replaces the whole dev database with the backup):

```powershell
# 1. stop the API and the worker (Ctrl+C in their windows; "docker compose stop api" if you used compose)
docker cp $dump rag-postgres:/tmp/restore.dump
docker exec rag-postgres psql -U postgres -d postgres -c "DROP DATABASE IF EXISTS ragplatform WITH (FORCE);"
docker exec rag-postgres psql -U postgres -d postgres -c "CREATE DATABASE ragplatform;"
docker exec rag-postgres pg_restore -U postgres -d ragplatform --exit-on-error /tmp/restore.dump
docker exec rag-postgres rm /tmp/restore.dump
cd backend; .\.venv\Scripts\Activate.ps1; alembic current; cd ..      # must show the revision you had before section 2
```

Time: about 10-60 seconds each way.

---

## 2. Apply migrations 0013 and 0014 to the dev database

`alembic` reads `MIGRATION_DATABASE_URL` from `backend\.env` (the superuser URL of the dev database on port 5433).

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
alembic current                  # expect: 0012 (head) or the revision you had. Write it down.
alembic upgrade head             # applies everything pending: 0013 (chat tables, RLS, app_chat_maint grants) and 0014 (optional retention)
alembic current                  # expect: 0014 (head)
cd ..
```

If `alembic current` before the upgrade shows something **older than 0012**, stop and send that line back: more than the two chat migrations would run. 0014 refuses to run, and changes nothing, if a tenant setting holds fewer than 30 retention days (only possible if someone set one through the 6a-12a settings route); the message names how many rows.

Time: a few seconds.

---

## 3. Settings in `backend\.env` (names only here; you type the values)

Open `backend\.env` in an editor. Never paste its content into a chat or a report. The names:

| Name | What to do |
|---|---|
| `SECRET_KEY` and `PLATFORM_SECRET_KEY` | **Two different random values**, each at least 32 characters. The app refuses to start with the committed placeholders (anything starting `change-me`, the two old example hex strings, anything shorter than 32 characters, or the two keys being equal). Generate each one straight to the clipboard and paste it into the file: `$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); (($b \| ForEach-Object { $_.ToString("x2") }) -join "") \| Set-Clipboard`. Changing them signs every dev user out; log in again. |
| `GROQ_API_KEY` | Your Groq key. Leave the line empty and the API never calls Groq. |
| `CHAT_RAG_ENABLED` | `true`. While it is `false` every non-timetable question gets the fixed "assistant not available" error and nothing is searched or sent. |
| `LLM_ANSWER_CHAIN` | `groq:openai/gpt-oss-120b`. **Not in the brief's list, but needed:** it is empty by default and then no model is ever called (answers are the retrieval-only fallback). |
| `LLM_CONDENSE_CHAIN` | `groq:openai/gpt-oss-120b` (the model registered for condense in 6a-13b). Without it the follow-up question goes to retrieval unchanged. |
| `LLM_ANSWER_REASONING_EFFORT` and `LLM_CONDENSE_REASONING_EFFORT` | **Recommended: `low` for both (owner decision after the real Groq run of 2026-11-30; `.env.example` has them as active lines). The code default stays empty.** `low` is valid only while every model in that purpose's chain supports it (the Groq gpt-oss models); with any other model in the chain the app refuses to start, by design, and you empty the setting. Empty means the parameter is not sent. Allowed values: `low`, `medium`, `high`, or empty. The hidden reasoning of the gpt-oss models counts against `CHAT_MAX_OUTPUT_TOKENS`, and a lower effort shrinks it. The answer setting applies to the answer call and the condense setting to the condense call, never the other way round. Both gpt-oss models accept all three values; the app refuses to start on any other value, or when a model in that purpose's chain does not accept the value (the message names the setting and the model key). `llm_smoke` and `eval_chat` print the values in force on their first line, and `llm_smoke --condense` sends the condense value. |
| `LLM_ZDR_CONFIRMED` | **Leave it `false`.** Groq models start in development without it; it is the pilot gate and your decision, not part of this check. |
| `CHAT_MAINT_DATABASE_URL` | **Leave it unset (absent or empty).** Setting it turns on the worker's chat maintenance (the retention delete and the stale-answer sweeper), which waits for client question Q4 and the per-tenant retention review (plan 8.8). The role `app_chat_maint` has no password in this repo on purpose. |
| `EMBEDDING_MODEL_DIR` | Already `./models` if the e5-small files are in `backend\models\e5-small` (they are on this machine). Retrieval cannot embed the question without it (`search_unavailable`). |
| `WORKER_DATABASE_URL` | Needed for the worker of section 5 (the `app_worker` role, example in `.env.example`). |

Check what is set **without printing any secret** (secret names show only `set`, `EMPTY` or `MISSING`; the harmless settings show their value):

```powershell
$plain = "CHAT_RAG_ENABLED","LLM_ANSWER_CHAIN","LLM_CONDENSE_CHAIN","LLM_ZDR_CONFIRMED","EMBEDDING_MODEL_DIR","ENVIRONMENT"
$secret = "SECRET_KEY","PLATFORM_SECRET_KEY","GROQ_API_KEY","CHAT_MAINT_DATABASE_URL","WORKER_DATABASE_URL"
foreach ($n in $plain + $secret) {
  $m = Select-String -Path backend\.env -Pattern "^\s*$n\s*=\s*(.*?)\s*$" | Select-Object -Last 1
  $v = if ($m) { $m.Matches[0].Groups[1].Value } else { $null }
  $state = if ($null -eq $v) { "MISSING" } elseif ($v -eq "") { "EMPTY" } elseif ($plain -contains $n) { $v } else { "set" }
  "{0,-26} {1}" -f $n, $state
}
```

Expected: `ENVIRONMENT development`, `CHAT_RAG_ENABLED true`, both chains `groq:openai/gpt-oss-120b`, `LLM_ZDR_CONFIRMED false` (or MISSING), `CHAT_MAINT_DATABASE_URL` **MISSING or EMPTY**, the two keys and `GROQ_API_KEY` `set`.

If you will start the API with Docker Compose (section 4b) also put `SECRET_KEY` and `PLATFORM_SECRET_KEY` (the same two values) into the `.env` **next to `docker-compose.yml`**: compose refuses to start without them.

---

## 4. Start the API

### 4a. Locally (recommended: its console shows the log of every request)

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
uvicorn app.main:app --port 8000
```

Leave this window running the API and open a **new** PowerShell window (at the repository root) for everything after this. Start-up fails with a clear message if a key is a placeholder or two settings clash (for example a chain model that the start-up policy refuses). The first question loads the embedding model once (a few seconds, about 1.4 GB of memory).

### 4b. With Docker Compose (instead of 4a, never both: port 8000)

```powershell
docker compose up -d --build api
docker compose logs -f api         # Ctrl+C leaves the log; the container keeps running
```

The container reads the rest of its settings from the mounted `backend\.env` (the database and Redis URLs come from `docker-compose.yml` and point at the compose network). Stop it with `docker compose stop api`.

Check it is up (from the new window):

```powershell
Invoke-RestMethod http://localhost:8000/health
```

Time: 5-20 seconds (a minute for the first compose build).

---

## 5. Seed users and index the sample document (only if the dev database has none)

Check first. `student@acme.edu` should exist and Class 10-A should have a published document:

```powershell
docker exec rag-postgres psql -U postgres -d ragplatform -tAc "select email from app.users where email in ('student@acme.edu','teacher@acme.edu') order by 1"
```

### 5a. Seed (idempotent; it also resets the demo passwords to the documented ones)

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
python -m app.scripts.seed
cd ..
```

It creates the tenants `acme` and `default`, a student, teacher and admin each, Class 10-A (Mathematics and Physics), enrolments, teacher assignments and a published timetable for acme's 10-A (the question "When is my next lecture?" needs it). The seed prints the demo passwords; they are the dev ones in `README.md`.

### 5b. Start the ingestion worker (a third PowerShell window)

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
python -m app.workers.ingest
```

It exits with code 2 and says what is missing if `WORKER_DATABASE_URL`, Redis, `DOCUMENT_STORE_DIR` or the embedding model files are not right. It loads and verifies the model on start (a few seconds). Leave it running until the document is `ready`.

### 5c. Upload and publish the sample document as the seeded teacher

`docs\dev-e2e-sample-material.md` is made-up text about quadratic equations (with a short Marathi summary). Back in the command window, at the repository root:

```powershell
$base = "http://localhost:8000"
$sec = Read-Host "Teacher password (not shown)" -AsSecureString
$pw = [System.Net.NetworkCredential]::new("", $sec).Password
$login = Invoke-RestMethod -Method Post -Uri "$base/api/v1/auth/login" -ContentType "application/json" `
  -Body (@{ email = "teacher@acme.edu"; password = $pw; tenant_slug = "acme" } | ConvertTo-Json)
$auth = @{ Authorization = "Bearer $($login.access_token)" }
$pw = $null; $sec = $null

$classes = Invoke-RestMethod -Uri "$base/api/v1/me/classes" -Headers $auth
$cls = $classes | Where-Object { $_.name -eq "Class 10-A" }
$sub = $cls.subjects | Where-Object { $_.name -eq "Mathematics" }

$up = curl.exe -s -X POST "$base/api/v1/documents" -H "Authorization: $($auth.Authorization)" `
  -F "file=@docs\dev-e2e-sample-material.md;type=text/markdown" `
  --form-string "title=Sample: quadratic equations" --form-string "subject_id=$($sub.id)" --form-string "class_ids=$($cls.id)" | ConvertFrom-Json
$up.status                                  # expect: queued

# wait for the worker (a few seconds for a file this small)
do { Start-Sleep 3; $st = Invoke-RestMethod -Uri "$base/api/v1/documents/$($up.document_id)/versions/$($up.id)/status" -Headers $auth; $st.status } until ($st.status -in "ready","failed")
$st.error_code                              # empty when ready

Invoke-RestMethod -Method Post -Uri "$base/api/v1/documents/$($up.document_id)/versions/$($up.id)/publish" -Headers $auth | Select-Object status, chunk_count, flagged_chunk_count
```

Expected: `status published`, a `chunk_count` of 4-8, `flagged_chunk_count` 0 (a 409 `flags_acknowledgement_required` would mean the injection scanner flagged the sample: stop and send the output back). The worker window can now be stopped with Ctrl+C.

Time: the model check at worker start (seconds), then under a minute to index.

---

## 6. The check itself

```powershell
cd backend
.\.venv\Scripts\Activate.ps1

$env:CHAT_E2E_EMAIL  = "student@acme.edu"
$env:CHAT_E2E_TENANT = "acme"
$sec = Read-Host "Student password (not shown)" -AsSecureString
$env:CHAT_E2E_PASSWORD = [System.Net.NetworkCredential]::new("", $sec).Password
$sec = $null
```

**6.1 Smoke run: two questions, English** (about 40 seconds; run this first):

```powershell
python -m app.scripts.chat_e2e --lang en --only answerable,unrelated
```

**6.2 The full run: 12 questions, English then Marathi** (about 5 minutes: 20 seconds of pause between questions plus 1-10 seconds per answer):

```powershell
python -m app.scripts.chat_e2e --lang both
```

**6.3 Optional: read the answers** (prints the question, the answer text and the titles of the sources; sample data only). For Marathi to display, set the console to UTF-8 first:

```powershell
chcp 65001 | Out-Null; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $env:PYTHONUTF8 = "1"
python -m app.scripts.chat_e2e --lang both --show-text
```

(This is a second full run: 12 more questions of the 40 a day. Run only the part you need with `--only` and `--lang`.)

Other options: `--pause 30` (slower), `--class 10-A --subject Math` (which pair), `--base-url http://127.0.0.1:8000`. The script refuses any API that is not on this machine, and refuses outside `ENVIRONMENT=development`.

When you are done, clear the secrets from the session:

```powershell
Remove-Item Env:CHAT_E2E_PASSWORD, Env:CHAT_E2E_EMAIL, Env:CHAT_E2E_TENANT
```

---

## 7. Read the results

Each question is one line, for example:

```
en 1/6 answerable  route=rag outcome=answered first=1180ms total=1650ms tokens=946+210 citations=2 replace=no error=-
```

`tokens=` is `done.usage` (prompt+completion; a `~` in front means the provider reported none and it is an estimate). `first=` and `total=` are measured by the script, from sending the question. What each kind should look like with the sample document (the hint also prints with `--show-text`):

| Kind | Good result | Worth a look |
|---|---|---|
| `answerable` | `outcome=answered`, `citations` 1 or more, `replace=no`, `error=-` | `not_found` (the document is not published, or not found at the threshold); `fallback_retrieval_only` (the model failed: key, ZDR, quota or network, see the API log); `budget_retrieval_only` (a daily token budget is used up); `error=answer_unavailable` (`CHAT_RAG_ENABLED` or `LLM_ANSWER_CHAIN` not set); `error=search_unavailable` (embedding model files) |
| `follow_up` | `answered`; with `LLM_CONDENSE_CHAIN` set the question is rewritten before the search | `not_found` right after a good first answer (the condense step failed and the bare "give an example of that" found nothing: the API log says so) |
| `near_topic` | a refusal: `not_found`, `refused_by_model` or `no_valid_citations`; with `replace=yes` the shown text was retracted, which is normal for a refusal | `answered` with a cubic equation answer would be a false answer (B108); send it back |
| `unrelated` | `not_found`, `tokens=0+0` (no model call) | anything answered |
| `timetable` | `route=schedule`, `outcome=schedule_answered`, `tokens=0+0`, `citations=0` | `schedule_no_timetable` (no published timetable: seed) |
| `limit` | `answered` (the question has exactly 500 characters) | `http_422 message_too_long`: the server counted differently; send it back |

The summary at the end: `asked`, `finished` (a `done` or `error` event arrived), `stopped early` and why, outcomes, `replace events`, token sums, `errors` by code, `contract problems` (a stream that breaks the rules of `docs/api/phase6.md` section 4.2: **should be 0**), `waits for a 429`.

A 429 is waited out by itself (the line `429 chat_rate_limit_exceeded: waiting N s...`). The run **stops** (and says why) at the first 5xx (`chat_disabled`, `service_unavailable`, `internal_error`), at a wait above 5 minutes (a daily limit), after three waits for one question, or when the API cannot be reached. Exit code 0: all asked and no contract problem; 1: stopped early or a contract problem.

**What to send back**

1. The console output of 6.2 from `Logged in` to the last `waits for a 429` line (it holds no key, token, password, answer text or question text; `--show-text` output only if you choose to).
2. `alembic current` before and after section 2.
3. The names-only table of section 3 (it shows no secret).
4. If something is off: the last 30 lines of the API console around the failing question (the log holds ids and sample data, no key).
5. Your reading of the Marathi lines, if you read them: the Marathi questions and the sample summary were written by the model and have had no native review.

---

## 8. Safety

- **Sample data only.** The only document is `docs\dev-e2e-sample-material.md`, the only users are the seeded demo ones. Nothing real goes into the dev database for this check, and no real student text is asked.
- **Provider.** Groq is called by the API with `GROQ_API_KEY` (the script never sees or sends a key). **Groq Inference ZDR was enabled by the owner on 2026-11-26.** `LLM_ZDR_CONFIRMED` stays `false`: the pilot gate (the provider-side spending cap and the console check recorded) is not part of this check. In development the API starts without it.
- **No other work while it runs.** Do not run pytest, `run_tests`, `chat_report`, `eval_chat`, `llm_smoke` or another chat client during sections 6-7: the per-user limits (6 questions a minute, 40 a day, one stream at a time) and the stream slots live in Redis and are shared, and a second runner would also spend the Groq quota (free plan: about 8,000 tokens a minute, 1,000 requests a day for this model).
- **Pace.** 20 seconds between questions is three a minute, half the server limit. One answer used about 1,000 tokens in the 6a-13 runs; 8 of the 12 questions call the model (the unrelated and the timetable questions do not) and the condense step adds a little, so a full run is about 10,000 tokens.
- **Output.** The script prints no key, token or password, no answer text without `--show-text`, never a source snippet, and strips control characters from any text it shows. Server error messages are never printed, only their codes.
- **After the run:** stop the API (Ctrl+C or `docker compose stop api`), stop the worker, remove the three `CHAT_E2E_*` variables, and put `GROQ_API_KEY` back to empty (or `CHAT_RAG_ENABLED=false`) if the dev stack should not keep calling a provider. The backup of section 1 stays until you have read the results.

---

## 9. Rollback

From the least to the most drastic.

1. **Switch the chat off, keep everything.** In `backend\.env`: `CHAT_RAG_ENABLED=false`, `LLM_ANSWER_CHAIN=`, `LLM_CONDENSE_CHAIN=` (empty), `GROQ_API_KEY=` (empty); restart the API. Then no provider is ever called; the timetable answers still work. For one tenant: `PATCH /api/v1/admin/chat/settings` with `{"chat_enabled": false}` as that tenant's admin.
2. **Remove what the check created.** Conversations: as the student, `GET /api/v1/chat/conversations` and `DELETE /api/v1/chat/conversations/{id}` for each (messages, citations and ratings go with it). The sample document: as the teacher, `DELETE /api/v1/documents/{document_id}` (a soft delete; the tenant admin can purge it). The per-user limit counters in Redis roll off within 24 hours.
3. **Restore the database** to the state of section 1 (the commands under "Restore later"). This is the dependable way back from migrations 0013 and 0014 and it also removes the sample document and any conversations. Restart the API afterwards.
4. **Alembic downgrade** (`cd backend; alembic downgrade 0012`) is possible but drops **all chat tables with their data**, and 0014's downgrade refuses (changing nothing) while any tenant has no retention period set, which is the default for every tenant created since 0014. If it refuses, use the restore.
5. **Secrets.** The old keys are gone from `.env` unless you saved them; a restore does not bring them back, and it does not need to (the database holds only password hashes, not keys).

---

## 10. Frontend render lab on a phone (steps 6b-4, 6b-5b and 6b-5c)

The page `/dev/chat-lab` shows the chat language radio group (the one of the Settings page since 6b-14), every chat label in English and Marathi, a Devanagari typography sample and, since 6b-5b, the "Answer rendering" section (the answer renderer on samples, pasted text and a stream). It exists only in the dev server (`npm run dev`), never in `npm run build`, and it calls no backend. The checks below come from reading `frontend/vite.config.ts`, the installed Vite 5.4 host check and `getTenantSlug` in `frontend/src/api/client.ts`; nobody has opened it on a phone yet.

1. Put the PC and the phone on the same Wi-Fi network (not a guest network that isolates clients).
2. From `frontend\`: `npm run dev`. The `--host` flag is **not** needed: `vite.config.ts` already has `server.host: true`, so Vite listens on all interfaces. Vite prints a `Network:` line such as `http://192.168.1.23:5173/`.
3. On the phone open `http://<that address>:5173/dev/chat-lab` (for example `http://192.168.1.23:5173/dev/chat-lab`).
4. If the page does not load: Windows Defender Firewall must allow Node.js on the **private** network profile for port 5173 (the first run usually shows a prompt; answer Allow). Type the address with `http://`, not `https://`.
5. `server.allowedHosts` needs **no change**: it is `[".localhost"]`, but Vite always allows IPv4 addresses (`isHostAllowedWithoutCache` returns true for any IPv4 host). A name such as `mypc.local` would be refused (403 "Blocked request"); use the IP address, or allow the name with `VITE_DEV_ALLOWED_HOSTS` (point 6 and section 11, point 2).
6. **Tenant on the phone.** `getTenantSlug` has no tenant for an IP address: the hostname `192.168.1.23` has more than two dot-separated parts, so the first part, `192`, becomes the tenant slug (the `?tenant=` parameter is only read when that rule does not match, so it does not help on an IPv4 address). The lab does not need a tenant. The app's start-up still sends one public-branding request and one session refresh with the slug `192`; they fail, the app falls back to default theme tokens, and the lab page itself makes no call. A **login on the phone does not work** this way. Making it work needs a hostname whose first label is the tenant (for example `acme.<ip>.nip.io`) **and** that name allowed in the dev server: start it with `VITE_DEV_ALLOWED_HOSTS=.nip.io` (PowerShell: `$env:VITE_DEV_ALLOWED_HOSTS = ".nip.io"`; section 11, point 2). `vite.config.ts` is not edited.
7. On the phone, choose `मराठी` in the "Chat language" radio group. The choice is stored in that browser only (key `chat_ui_language`), and the Marathi build flag is on in `npm run dev` (see below).
8. **Answer rendering (step 6b-5b).** Scroll down to the section "Answer rendering" (it sits below the Devanagari typography block). The controls are one column on a phone, each at least 44 px high. The preview is the framed box under the controls; it shows the renderer's output for the text in the text area.
9. **Samples.** Pick each entry of "Sample answer" in turn. For every one, check on the phone: lines wrap and the page never scrolls sideways; headings are clearly bigger than the body but smaller than the page title; the list numbers start where the text says (the list sample starts at 3); a long code line scrolls **inside its own box** (drag it sideways with a finger) and the rest of the page stays still; bold and italic Devanagari look right and no letters are split; the maths sample draws its formulas as maths (since 6b-5c; on a browser without MathML it shows the raw TeX in a dashed box instead, see the Maths checks below); cite tokens show as plain `[S1]`.
10. **Hostile samples** (the entries that start with "Hostile:"). Each must show only text: no link you can tap, no image or empty image box, nothing that moves, no change to the rest of the page. The HTML sample appears as the visible tags; the `javascript:` link appears as its words; the tracking-image sample shows only the alt text; the bidi sample reads left to right; the 100-level list shows at most three nested levels and then flat lines.
11. **Stream it.** Choose a sample, set "Speed" (slow, normal, fast: one character every 150, 50 or 8 ms), tap "Stream it", and watch. What to judge: an unclosed `**` or `\(` stays plain text until it closes (no flash of bold or of a half formula); an open code fence is a code box from the first line; the lines **above** the growing paragraph do not jump; the page does not shift when a list or heading starts. "Show all" stops the stream and shows the full text. Try the "Half-open formula" sample at slow speed first.
12. **Language attribute.** Tap `en`, `mr` and `unknown` under "Language attribute". With `mr` the Devanagari typography of 6b-4 applies (more line height, no letter spacing). With `unknown` the answer has no `lang` attribute (check on a desktop browser with the developer tools; on the phone you will see no difference for English text).
13. **Your own text.** Paste any answer into "Answer text" (for example one saved by `stream_probe.ts --save`); the preview follows every keystroke. Then tap "Stream it" to replay it.
14. **Keyboard and screen reader (optional).** With a Bluetooth keyboard, Tab reaches a code box (a focus ring shows) and the arrow keys scroll it. A screen reader announces it as "Code block" (in Marathi when the Marathi flag is on and the answer language is `mr`).
15. **What to send back.** The sample name, the speed and the language setting, and a photo or a sentence about what looked wrong. Nobody has run this lab on a phone yet.

### 10a. The "Maths" section (step 6b-5c)

The section "Maths" is the last one on `/dev/chat-lab` (below "Answer rendering"). It lists the whole ordinary TeX corpus (79 formulas). Every formula is shown twice, inline and as display maths, side by side on a wide screen and stacked on a phone, with its raw TeX in small grey type under each. The browser draws the maths itself (MathML); the only thing fetched is the maths library, once, when the first formula appears. **Nobody has opened this section on a phone yet: these are the checks to make.**

16. **Support line.** Under the heading one sentence says whether the browser draws MathML. On current Chrome (Android), Safari (iPhone), desktop Chrome, Edge and Firefox it says "This browser draws MathML". If it says the opposite, you are on an old browser: every formula then shows its TeX source, which is the fallback working as designed; note the browser name and version and stop.
17. **First look.** Scroll the list. For the first few entries (quadratic, fraction, sqrt, power) check: the fraction bar is a thin line between numerator and denominator; the root sign has a bar over its content; powers and indices are smaller and raised or lowered; letters are italic, digits upright; the operators have sensible space around them. Nothing may look like plain text with slashes and carets.
18. **Display against inline.** In the right-hand cell (display) a big formula (sum, integral, limit, matrix) is centred, with the limits above and below the sign; in the left-hand cell (inline) the same formula is smaller and sits on the text line with limits at the side. A matrix and a system of equations keep their rows and columns aligned, with brackets or a brace that grow to the height of the content.
19. **Special shapes.** Check these by name: `hat-bar-dot` and `vector` (accents sit centred above the letter, not far above or to the side), `overline` (a line over the 3), `prime` (f with a small prime), `widehat`, `xrightarrow` (an arrow with the label above it), `binomial` (two stacked numbers in brackets, no bar).
20. **Marathi.** `text-mr`, `text-mr-plain`, `text-mr-numbers` and `text-hi` have Devanagari words inside the formula. The words must be in a Devanagari font (the same look as the Marathi blocks above), conjuncts such as क्ष and joined letters must not be split, and the words keep their spaces. Compare `text-mr` with the Marathi paragraph above: the letters should match.
21. **Wide formulas.** Find the longest ones (`long-ascii` under "Show the hostile samples", `matrix`, `sum`). A formula wider than the screen scrolls **sideways inside its own box** (drag it with a finger); the page itself never scrolls sideways.
22. **Text size.** Change the phone's system text size (Settings, Display, Font size) to the largest, or pinch-zoom the page, and reload. The formulas must grow with the text around them and stay legible; nothing is cut off at the top or bottom; the box still scrolls sideways when too wide.
23. **The fallback look.** Tap "Show the fallback (raw TeX only)". Every formula turns into its TeX source in a dashed box (monospace), and the button looks pressed. Tap again to return to maths. This is what a student sees if a formula cannot be drawn.
24. **Your own TeX.** Type in "Your own TeX" (no delimiters), for example `\frac{1}{2} + \sqrt{x}`, then `\href{javascript:alert(1)}{click}` and `\frac{1`: the first draws as maths; the other two show their TeX as source and never a link, never an error message.
25. **Hostile samples.** Tap "Show the hostile samples". Scroll through them: no entry may show a tappable link, an image, a coloured box or an error message from the library. Some draw as maths (for example the 100-deep fraction may show as source, a plain `\frac{1}{2}` inside text stays maths); others show their source. Both are fine.
26. **Screen reader (optional).** With TalkBack (Android) or VoiceOver (iPhone) on, swipe through three formulas. Nothing is announced from a label (none is set). Write down what you hear (for example "x squared", or only "x 2"); 6b-12 uses this.
27. **What to send back.** The phone, the browser and its version, the entry names that looked wrong (they are printed above each pair), and a photo. The things most likely to be wrong on a phone are the math font (a phone without a math font draws spacing and brackets badly), accents above letters, and stretchy brackets.

### 10b. The "Sources" section (step 6b-8)

The section "Sources (chips and panel)" is the last one on `/dev/chat-lab` (below "Maths"). It holds ten made-up answers with citations. **Nobody has opened it on a phone yet: these are the checks to make.** Open the lab as in steps 1 to 6 above.

28. **One source.** In `one-source` the text ends with a small box `[S1]`. It is the chip. Tap it: a panel "Sources" opens under the answer, the one source gets a thick bar on its left and a ring around it (not only a colour change), and the page does not jump. Tap the "Sources (1)" button: the panel closes. Tap it again: it opens.
29. **Touch target.** The chip is small, but it must be easy to hit with a thumb, also when two chips stand next to each other (`fallback`). If you often hit the wrong one or miss, say which sample and which phone.
30. **Three and eight sources.** In `three-sources` the token `[S4]` has no source and stays plain text (no box). Tap `[S3]`: that source is highlighted and the screen scrolls only as much as needed to show it. In `eight-sources` tap `[S7]` while the panel is closed: it opens, the page moves a little (only if the source was off the screen) and the highlighted source is in view. Tap `[S2]` next: the highlight moves; the page does not jump back to the top.
31. **Twelve citations.** In `twelve-sources` the button says "Sources (10)", the list stops at `[S10]` and the tokens `[S11]` and `[S12]` stay plain text.
32. **Streaming.** In `streaming` the answer shows `[S1]` and `[S2]` as plain text and there is no "Sources" button. Tap "Deliver the citations event": the two tokens become chips and the button appears. The words of the answer must not move sideways or wrap differently (a small change of height from the new button below is expected).
33. **Long names.** In `long-title` the title is a long unbroken string and the second source has a very long heading path and snippet. Nothing may make the page scroll sideways; the title is cut after 200 characters with "…", the snippet after 400 and shows four lines at most.
34. **Marathi.** In `devanagari` the answer, a title, a heading path and a snippet are Devanagari. Letters must not be split or overlap. Open Settings (section 16) and choose `मराठी`, then come back and look at the labels: "स्रोत (2)" on the button, "पाने 12 ते 14" for the page range; the digits are the ordinary 0 to 9.
35. **Hostile.** In `hostile` open the panel and read the first source: the title, the heading and the snippet are shown as the plain characters (you see `<img src=x ...>`, `<script>`, a `javascript:` line, `![pixel](...)`, `$$\frac{1}{2}$$`). There must be no tappable link, no image, no bold text, no formula and nothing that moves. The snippet says `[S1] [S2] [S3]` and `[S2]`: none of these inside the panel is a chip.
36. **Missing fields.** In `missing-fields` the button says "Sources (4)". Source 1 has no title, source 2 has no snippet and no location, source 3 has an unknown kind and shows no location line, source 4 shows only the first of two entries with that label, and the bad label is not shown at all.
37. **Keyboard and screen reader (optional).** With a Bluetooth keyboard: Tab reaches each chip (a ring shows); Enter or Space opens the panel and puts the focus on the source (a ring shows on it). With TalkBack or VoiceOver: a chip is announced as "Source 2, button, collapsed" (expanded after opening); the source you land on is announced as "Source 2". Neither announces any document text as a name.
38. **What to send back.** The phone, the browser, the sample name, and a photo or a sentence about what looked wrong. The things most likely to be wrong on a phone are the chip being hard to hit, the page moving when a source gets the focus, and Devanagari in the snippet.

**Marathi flag.** `VITE_CHAT_MARATHI_UI`: on in dev builds, off in production builds. `VITE_CHAT_MARATHI_UI=true npm run build` turns it on in a production build (only after the owner signs the Marathi off); `VITE_CHAT_MARATHI_UI=false npm run dev` shows what students see while it is off. Print the review table with `npm run --silent chat:labels > labels.md`.

## 11. The student chat page on a phone (step 6b-6)

(Since 6b-7 sending is connected: points 11 and 12 below describe the 6b-6 state. The streaming checks are in section 12.)

The page is `/chat`. A student lands on it after login and when opening `/`. In 6b-6 **sending is not connected** (the controller is a stub; 6b-7 connects it), so on a phone you can check the layout, the pickers, the question box and the states, but no answer will come. Unlike the lab, the page needs a login, so the phone must reach the app under a **host name whose first label is the tenant**. An IP address cannot carry the tenant: `192.168.1.23` gives the slug `192` (section 10, point 6).

1. Same Wi-Fi as in section 10. From `frontend\`: `npm run dev`. Note the `Network:` address Vite prints (for example `192.168.1.23`).
2. **Allow the host name (no file edit).** The dev server accepts only `.localhost` (and IPv4 addresses) by default. Stop `npm run dev` and start it again with the extra host in the environment: PowerShell `$env:VITE_DEV_ALLOWED_HOSTS = ".nip.io"; npm run dev` (Bash: `VITE_DEV_ALLOWED_HOSTS=.nip.io npm run dev`). The value is a comma-separated list of plain host names (a leading dot allows all subdomains, at least two labels after it, so `.nip.io` is fine and `.com` is refused); an invalid entry is ignored and the start-up prints one line with its number. Nothing is committed and nothing needs to be put back; close the terminal or unset the variable (`Remove-Item Env:VITE_DEV_ALLOWED_HOSTS`) when you are done.
3. On the phone open `http://acme.192.168.1.23.nip.io:5173/` (use your own address, **dotted**, with the tenant `acme` as the first label; the dashed form `acme-192-168-1-23.nip.io` gives the wrong slug). The phone needs internet DNS for `nip.io`. `getTenantSlug` then reads `acme` from the first label. This path was read from the code and has not been tried on a phone.
4. Sign in with the demo student (`student@acme.edu`, see README.md). You should land on the chat page without choosing anything. Opening `http://acme.192.168.1.23.nip.io:5173/` again while signed in must also end on the chat page, and the Back button must not bounce you.
5. **Layout.** The title, the picker (Class, then Subject), an empty message area with the invitation, and the question box at the bottom of the screen. The page itself must not scroll up, down or sideways; only the message area scrolls (nothing to scroll yet).
6. **Keyboard.** Tap the question box. The on-screen keyboard opens; the question box and the Send button must stay visible directly above it. Android Chrome: the page shrinks (the viewport tag has `interactive-widget=resizes-content`). iPhone Safari does not support that tag: the keyboard covers the lower part of the page and Safari scrolls the page up so the box stays visible; check that the box and Send are both still reachable, and report what you see. Rotate the phone and check again.
7. **Typing.** Type three lines (the Enter key on a phone makes a new line and never sends). The box grows up to 6 lines, then scrolls inside itself. The counter under the box reads `n / 500`. Paste 501 characters: the counter turns bold red, a sentence says the question is too long, and Send is off. With a Marathi keyboard, type a word and confirm it with the space bar or the Enter key: nothing may be sent (Send is off anyway in this step, so only the line-break behaviour is visible).
8. **Picker.** Pick a class: the Subject list fills with that class's subjects. Change the class: the subject is cleared. Both fields are at least 44 px high.
9. **The skip link.** With a Bluetooth keyboard: Tab once from the top of the page reaches "Skip to the question box" (it shows only while focused); Enter moves the cursor into the question box.
10. **From the class page.** Open "My Enrolled Classes", pick a class, tap "Ask about this class": the chat page opens with that class already chosen.
11. **Not connected.** Under the picker a line says that sending questions is not switched on yet, and Send is always off. That is expected until 6b-7.
12. **The other states.** "No classes" needs a student who is in no class (none is seeded). "Switched off" (503 `chat_disabled`) cannot be seen on the real app yet: the page only learns of it from a send or a conversation create, which 6b-7 adds; it is covered by the tests.
13. **What to send back.** The phone and browser, a photo of the page with the keyboard open, and anything that scrolls, jumps or is hidden.

## 12. Real streaming check in the browser (step 6b-7)

Since 6b-7 the page sends questions for real: it creates the conversation, reads the answer stream, shows tokens as they arrive (at most one redraw per animation frame), and ends with the right notice. **Nobody has run this against the real backend yet** (6b-7 was built and tested on synthetic streams only; real transcripts become fixtures in 6b-3c). These are the checks for you to run, after sections 1 to 6 (database backed up, migrations applied, `backend\.env` set by you, API and worker running, the sample document published) and with the frontend started by `npm run dev` (open `http://acme.localhost:5173/`, sign in as the demo student, pick the class and subject of the sample document).

**Changed by 6b-9 (section 13):** a stream that dies after the first event is now looked for in the stored messages ("Still working on your answer", then the stored answer, or the "stopped part-way" line after about 2.5 minutes); and "Try again" after a 429 is off until a countdown ends. Check 7 (offline mid-stream) and check 9 (second tab) below are therefore re-done in section 13; read them there.

Keep the browser developer tools open on the Network tab (filter "chat") for checks 7 to 10. A "turn" below means one question and its answer.

1. **Schedule question (no model).** Ask "When is my next lecture?". The answer appears at once (a single piece, no provider call). Under it the line "This answer comes from your timetable." and no button. The hidden status text for a screen reader (select the element with role `status` in the Elements tab) reads "The answer is ready. This answer comes from your timetable."
2. **Answered.** Ask a question the sample document answers. The text grows in pieces, not in one block; while it grows, Stop is visible beside Send and Send is off. At the end Stop is gone, there is no notice and no button, each `[S1]` label turns into a small chip when the stream ends (see section 10b for what to check on the chips and the sources panel), and the cursor is in the question box. The Network tab shows one `POST /chat/conversations` (first question only) and one `POST .../messages` that stays open until the end.
3. **not_found.** Ask something the material does not cover at all ("what is the capital of Mars"). You see the fixed refusal sentence, the line "This could not be answered from your class material." and the button "Ask again" (no "Try again"). Press "Ask again": a new turn appears with the same question (the question shows twice), and the Network tab shows a **different** `client_request_id` in the request body.
4. **refused_by_model with a replace.** Ask a question that is close to the material but not answered by it (for example the same topic with a made-up detail). If the model writes an answer without a valid source label, the server retracts it: the text you were reading must be **replaced** by the refusal sentence, with none of the earlier text left on the page (select all and look), and the same notice and "Ask again" as in check 3. This depends on the model's behaviour and may not happen on demand; if it does not, say so in your notes (the swap itself is covered by tests).
5. **Fallback after the breaker.** As the tenant admin send `PATCH /api/v1/admin/chat/settings` with `{"allowed_llm_providers": []}` (no model at all; `docs/api/phase6.md` section 3.5), then ask the sample-document question as the student. The answer is the honest sentence with passages, shown as the server sent it; the line "Showing passages from your class material only." is shown and there is no button. Put the setting back to `null` afterwards. (To see a real breaker, take the provider key out of `backend\.env` as in section 9 point 1 instead; for the student the result is the same.)
6. **Stop mid-answer.** Ask for a long answer ("explain everything about the sample document in detail"). While it grows press Stop with the mouse. The text stops growing, the part that arrived stays, the line "The answer stopped part-way. You can ask again." appears, and **only** "Ask again" is offered (no "Try again"). Repeat with the keyboard only: Tab to Stop, press Enter (and once with Space). After Stop the cursor is in the question box. In the history route (or the database) the stored row of the first turn is `cancelled` with `partial: true`. Press "Ask again": a new turn with a new `client_request_id`.
7. **Offline mid-stream.** Ask a long question; while it grows switch the browser to Offline (Network tab) or turn Wi-Fi off. Within a moment (or at the latest after 30 seconds without any byte) the same "stopped part-way" line and "Ask again" appear. Go online and press "Ask again": it works with a new id. Then, **before** sending, go Offline and send a question: you see "We could not reach the server. Check your connection and try again." with "Try again"; go online and press it: the same question is sent with the **same** `client_request_id` as the failed try (compare the request bodies), and the stored conversation holds one copy of the question.
8. **Double click.** Type a question and double-click Send quickly, then hold Enter for a second. Exactly one question appears and the Network tab shows one `POST .../messages`.
9. **Second tab.** Open the chat in a second tab as the same user, ask a long question in tab A, and straight away ask one in tab B. Tab B shows "An answer is still being written. Please wait until it is finished." with "Try again". After tab A has finished, press "Try again" in tab B: it sends the same question with the same `client_request_id` as the refused try, and gets its answer. (If the tenant limit is reached the text says the assistant is busy instead; the buttons are the same.)
10. **Token expiry in the middle of a session.** Set `ACCESS_TOKEN_EXPIRE_MINUTES` to 1 in `backend\.env` (you type it), restart the API, sign in, wait two minutes without using the page, then ask a question. The Network tab shows `POST .../messages` answered 401, one `POST /auth/refresh`, and a second `POST .../messages` with the **same** `client_request_id`; the answer then arrives normally. If the refresh itself fails (for example after signing out in another tab) you see "Your session has ended. Please sign in again." and no button. Put the setting back.
11. **Logout during a stream.** Ask a long question and sign out while it grows. The stream request in the Network tab turns "(canceled)" at once and you land on the login page. Sign in as another student or teacher in the same browser: the chat page is empty. Sign in as the first student again: the earlier question and answer are not on the page (history comes in 6b-10). Nothing about the chat is in the browser's Application tab (Local Storage holds only `chat_ui_language`).
12. **Scrolling.** During a long answer scroll up a little: the list stops following and a button "Jump to latest" appears (at least 44 px high). Tap it: the list goes to the end and follows again. With the system setting "reduce motion" on, the jump is instant, not smooth. Your own new question always brings the list to the end.
13. **What to send back.** For each check: pass or fail, the browser, and for a fail a screenshot and what the Network tab showed (status codes, and whether the `client_request_id` was the same or different; never paste a token).

What only a real run can show: that the bytes reach the browser as separate events through the Vite proxy (since 6b-11 the dev proxy asks for an uncompressed stream and has a 120 s read timeout, and `frontend/scripts/sse_check.ts` measures it; see `frontend/README.md`, section "SSE behind a proxy"), how long the first token takes, and how the answer looks on a phone while it streams.

## 13. Limits, countdown and polling on a phone and in the browser (step 6b-9)

6b-9 adds a countdown before "Try again" (the 429 variants, 503 `service_unavailable`, 500 `internal_error`), our own capacity texts, and a look for the stored answer when the connection dies after the server took the question (and for a 409). **Nobody has run this on a phone or against the real backend**: it was built and tested on synthetic streams, a fake clock and a fake messages route. These are the checks for you to run.

### 13a. The lab ("Limits", no backend, a phone is fine)

Open `/dev/chat-lab` as in section 10, scroll to the last section "Limits (countdown and polling)".

1. **5 s countdown.** Tap Start in "Fake countdown of 5 s". The line reads "Try again in 5 seconds" and counts down once a second to "You can try again now". The "Try again" button under it is grey until the end and then turns on.
2. **90 s countdown and the sleeping phone.** Tap Start in the 90 s box. Tap "Sleep 30 s" once: the number jumps by 30 at once (60 or 59). This is the check for a locked phone: now also start it, **lock the phone for 20 seconds, unlock**, and the number must be about 20 lower than before, right away, not a second later.
3. **300 s countdown.** The line says "Try again in a few minutes" (no number) and does not change for the first minute. Tap "Sleep 30 s" about 6 times (180 s): the text becomes "Try again in 119 seconds" (or near) and counts down.
4. **The poller.** Tap Start in the poller box (it says "Still working on your answer"). Pick the reply "pending" and tap Step four times: the log shows checks at 3, 8, 16, 29 s. Step again: 44 s, 59 s (every 15 s). Tap Step until it stops: after about 150 s it says "The answer stopped part-way. You can ask again." Pick "throttled" and Step: the next check is later than before. Pick "found" and Step: it says "The stored answer arrived".
5. **Marathi.** Switch the language: the countdown and the poller text show in Marathi (the Marathi is not reviewed yet).

### 13b. A 429 on the real page

Student chat page as in section 12. Ask about 7 short questions in a row (the limit is 6 per minute by default; the server's number is the truth).

6. The 7th question: our text "You are asking questions too quickly. Please slow down a little.", under it "Try again in N seconds" counting down, and a **grey** "Try again" button. The question box stays usable, but Send is grey while it counts. Type a few words in the box during the count.
7. When it reaches zero the line says "You can try again now" and a screen reader says it once (select the element with role `status` in the Elements tab: it must not change every second; it changes once at the start and once at the end). Because you typed something, "Try again" is gone and Send is on: sending uses a **new** `client_request_id` (Network tab). Repeat the 7-question burst and type nothing this time: "Try again" turns on and sends the **same** `client_request_id` as the refused try.
8. Nothing is sent by itself: wait a minute after the countdown ended, the Network tab shows no new `POST .../messages`.
9. Leave the page to the other student page and come back during a countdown: it is gone (a new page). Sign out during a countdown and sign in as another user: no countdown.
10. **Visible again.** Start a countdown, switch to another app (or tab) for 30 seconds, come back: the number is already right, with no jump back.
11. **Second tab (replaces check 9 of section 12).** Ask a long question in tab A and straight away one in tab B: tab B shows "An answer is still being written. Please wait until it is finished." with a short countdown and a grey "Try again" that turns on; press it: same `client_request_id`.

### 13c. Kill the connection mid-answer

12. Ask a long question. While it is being written, switch the browser to Offline (Network tab) or turn Wi-Fi off, and switch it **on again within 10 seconds**. The page shows "Still working on your answer" (and no "Ask again"). The Network tab shows `GET .../messages?limit=10` after about 3 s, then 5 s later, 8 s later, then 13 s, then every 15 s (only one at a time). When the server has stored the answer, it appears (with its source chips if it has sources), "Still working" goes, and no second `POST` was sent. If the answer is still being written the server calls the row `pending`: you keep seeing "Still working".
13. Do the same but stay offline: after about 2.5 minutes the line "The answer stopped part-way. You can ask again." and "Ask again" appear (a new id).
14. While "Still working" shows, type a new question and send it: the old one closes with the "stopped part-way" line, the polling stops (no more `GET .../messages` for it), and the new answer arrives.
15. Switch to another app while "Still working" shows and come back: one `GET .../messages` is made at once.
16. **A 409.** Ask a question, and in the Network tab right-click the `POST .../messages` and "Replay XHR" is NOT enough (it is another id). To see a 409 for real: send, switch offline for one second right at the first byte, go online, press "Try again" (same id): the server answers 409 and the page shows the stored answer instead of the old "We already received this question".
17. **What to send back.** For each check: pass or fail, the phone and browser, and for a fail a screenshot and the Network tab (status codes, the timing of the `GET`s, whether the `client_request_id` was the same or new; never paste a token). Note anything in the Marathi that reads wrongly.


---

## 14. History, stored chats, New chat, delete and feedback on a phone and in the browser (step 6b-10)

Nothing here was run against a real backend, a provider or a real stream when step 6b-10 was built: the tests use a fake REST api and synthetic streams. These checks are for the owner's phone and a real, seeded dev stack (sections 2 to 4). Use a student account with at least two chats that have answers with sources, one chat with no answer yet, and a second student account.

### 14a. The lab ("History and feedback", no backend, a phone is fine)

Open `/dev/chat-lab` as in section 10 and scroll to "History and feedback".

1. **Rows.** The first five rows are a long title with no spaces, a Marathi title, a hostile title (it contains `<img ...>`, `javascript:`, a markdown image, `$$x^2$$` and a `<script>` text), a row with no subject and a row with no title. Every title is plain text, at most two lines, and never makes the page scroll sideways. The hostile title shows its characters as text, nothing is clickable inside it, no image loads. Long-press a row: no tooltip with the title.
2. **Dates.** Every date uses 0-9 digits, also after you switch the language to Marathi (the month name changes to Marathi, the digits do not).
3. **Feedback states.** Five boxes: not rated, saved up, saved down with a comment, a server that never answers, a server that fails. Each thumb is at least 44 px; the pressed one looks different without relying on colour only; "Change feedback" reopens the box with the comment. The counter reads "N / 500"; paste 501 characters: the counter turns red, our "too long" text shows and Send is grey. In the failing box, Send shows our error text and a "Try again" button, never a server text.
4. **Dialog.** Tap "Show the confirmation dialog": the focus is on Cancel (see the ring), Tab and Shift+Tab never leave the dialog (the page behind is not reachable), Escape closes it and the focus is back on the button you used. On a phone the dialog is a bottom sheet and the keyboard does not hide the buttons.

### 14b. History on the real page

Student chat page as in section 12.

5. Tap **History**. On a wide window the list is a column beside the chat; on a phone the list takes the whole screen and the chat area is gone, with a visible **Back to chat** button. There is no overlay (nothing floats above the keyboard).
6. Newest chat first. A row shows the first question (clamped), the class, the subject and the date. The Network tab shows one `GET /api/v1/chat/conversations?limit=20` and no other call before you tapped History.
7. With more than 20 chats: **Show older chats** adds the next 20 (the request carries `cursor=`). After 100 chats the button is gone and the line "Only your latest 100 chats are shown." appears, and no more requests are made.
8. Switch the browser to Offline, tap History: a skeleton, then our "no connection" text with **Try again**. Switch on again, tap Try again: the list appears. The same with the server stopped (an error text from our table, never the server's words).
9. Language: Marathi shows Marathi labels; the digits of the dates stay 0-9.

### 14c. Open a stored chat

10. Tap a row. The address becomes `/chat/<uuid>`, the messages load (skeleton first), the answers show their source chips and the Sources panel, the class and subject show as plain text (no pickers). A chat with more than 30 messages shows **Show earlier messages**; it loads the older page above and keeps your place.
11. Type a follow-up question and send it. It goes to the same chat (Network: one `POST /api/v1/chat/conversations/<id>/messages`, no `POST /api/v1/chat/conversations`). The scope stays locked.
12. A chat whose last answer was cut short (Stop or a dead connection): the same plain notice as in a live chat ("The answer stopped part-way. You can ask again.") and **Ask again**. A refused answer shows the same refusal line as live. A chat with an answer that is still being written (ask a long question, reload the page at once, open the chat from History): "Still working on your answer", then the answer appears without a reload.
13. **Deep link after login.** Copy the address of a stored chat, sign out, paste the address, sign in as the same student: you land on that chat. Sign in as a teacher instead: you land on the teacher page, never on the chat.
14. **Another account's chat.** Sign in as student B and paste the address of student A's chat: the page says "This chat was not found" with a **New chat** link. Do the same with an address made up of random letters (`/chat/hello`) and with a valid-looking but unknown uuid: the three screens look exactly the same. For the made-up one the Network tab shows NO request at all. A student who was removed from the class and opens their old chat sees the same screen.
15. Offline while opening a stored chat: our network text and **Try again** (not "not found").

### 14d. New chat

16. On a stored chat tap **New chat**: you land on `/chat` with empty messages and the class and subject pickers free again.
17. After you asked one question on `/chat` (answer finished) tap **New chat**: the page starts over at once, the pickers are free, the old messages are gone, and no question is asked.
18. While an answer is still being written tap **New chat**: a dialog asks "Start a new chat?". Cancel: the answer keeps coming. Confirm: the answer stops (the stream request shows as cancelled in the Network tab) and a fresh page opens.
19. The same buttons exist inside the History view; on a phone they work the same.

### 14e. Delete

20. On an open chat tap **Delete chat**: a confirmation appears first; Cancel changes nothing and sends nothing (Network: no `DELETE`). Confirm: one `DELETE /api/v1/chat/conversations/<id>` and you are taken to `/chat` (a new chat). Open History: the chat is gone. The text of the dialog says only that the chat is removed from your history (it must not name a number of days or servers).
21. In History, delete a row that is not the open chat: the row disappears only after the server has answered (watch the Network tab: with throttling set to Slow 3G the row stays until the `204`).
22. Stop the backend (or go offline) and confirm a delete: the dialog stays open with our error text, the row stays, nothing is removed.
23. While an answer is being written there is no **Delete chat** button in the toolbar and none on the row of the running chat; the rows of other chats still have theirs. It returns when the answer ends.
24. Press the browser Back button after deleting the open chat: you do not see the deleted chat (the page shows "This chat was not found").
25. Sign out and sign in as another student on the same browser: History shows only their chats; no title of the first student appears anywhere, also not while the list loads. Open DevTools > Application: local and session storage hold no chat text; the only chat key is `chat_ui_language` (a language code), next to the public branding cache `app_branding_<tenant>` and the shell's `app_theme`, `sidebar_collapsed` and `tenant_slug`.

### 14f. Feedback

26. Under a finished answer there are two thumbs. Tap one: the comment box and the counter open, nothing has been sent yet (Network). Tap **Send feedback**: one `PUT /api/v1/chat/messages/<id>/feedback`; the box closes, the thumb stays marked, "Thank you. Your feedback was saved." shows. Double-tap Send quickly: still one request.
27. **Change feedback**: reopen, choose the other thumb, Send: a second `PUT` replaces the rating. Reload the chat from History: the saved rating shows.
28. No thumbs under a timetable answer, a stopped or interrupted answer, or an error.
29. A comment is never in the address bar, the tab title, a tooltip or the Network URL (it travels only in the `PUT` body).

### 14g. What to send back

For each check: pass or fail, the phone and browser, and for a fail a screenshot and the Network tab (status codes, the URLs, whether a `DELETE` or `PUT` was sent when it should not have been, and the `GET .../messages` calls).

## 15. The new chat layout and the thinking state (step 6b-13)

Nothing here has been looked at on a phone: the tests check class tokens and structure, because jsdom has no layout and no CSS. Since 6b-13 the controls of sections 11 to 14 are icons: **History** is the clock icon at the left of the top bar, **New chat** is the pen-on-square icon, **Delete chat** is the only item of the menu behind the three dots (it exists only for a chat that exists, and is greyed while an answer is being written), and **Stop** is the round square icon that takes the place of the round arrow (Send) while an answer is being written. Every icon has a text name for screen readers.

### 15a. The lab ("Chat layout", no backend, a phone is fine)

Open `/dev/chat-lab` as in section 10 and scroll to "Chat layout". Pick a scenario; switch "Phone width (360 px)" and "Full width".

1. **empty.** A short heading and the two selects in the middle; the top bar says "New chat". Choose a class and a subject, type a question, press Send: the dots appear at once, after about a second and a half the words come, then the thumbs. The selects are gone and the top bar shows the pill "Class 10A · Mathematics" (read-only: tapping it does nothing).
2. **thinking.** Three dots under your question, no text. **slow thinking.** The dots and, under them, "Still working on it…". In the real page this line comes after 8 seconds without a first word.
3. **streaming.** Some words and the round Stop button where Send was.
4. **finished.** The answer, the number chips and the Sources line, then the two small thumbs under the answer. Press a thumb: the comment box opens inside the message, in the flow, and nothing is covered.
5. **refusal.** The notice and "Ask again" are in a row under the thumbs, as text, never on top of the thumbs. **error.** The error text, "Try again in 12 seconds" and a greyed "Try again".
6. **long.** A long conversation scrolls inside its own area; scroll up and the round arrow appears just above the question box.
7. **hostile.** A title and a message with markup, a script text, a markdown image, a very long word: all plain text, nothing wider than the screen.
8. **The menu.** In any scenario tap the three dots: the pop-up sits under the button and stays inside the screen at 360 px; Escape (a desktop) or a tap outside closes it.
9. **Reduced motion.** Turn on "reduce motion" in the phone or system settings and reload: the three dots stand still, everything else is the same.
10. **Dark mode and contrast.** Switch the app theme: the bubble, the pill, the icons and the text keep a readable contrast; the dots are visible.
11. **Marathi.** Choose `मराठी` in the "Chat language" radio group of the lab (or in Settings, section 16): the new texts (Thinking…, Still working on it…, More options) show in Marathi. Since 6b-14 the top bar has no language control, so a long title has the room.

### 15b. On the real page

Student chat page as in section 12 (real stream). Check: Send shows the dots at once, before any word; they go at the first word; Stop (the same spot as Send) stops the answer; a second quick tap on Send's place does not stop it; the thumbs under a finished answer and "Ask again" under a refused one are both tappable; History opens beside the chat on a wide window (at least 1024 px) and replaces it on a narrower one; Delete chat is in the menu and asks first; the counter next to the question box appears only after about 400 characters. With a screen reader: "Thinking…" is read once after Send and nothing is read while the words arrive.

### 15c. What to send back

For each check: pass or fail, the phone and browser, and for a fail a screenshot. Most likely to be wrong: the menu pop-up near the screen edge, the top bar when a title is long and the language switch is on, the dots (animation and contrast), and Jump to latest overlapping the question box.

## 16. The Settings page and the chat language (step 6b-14)

Nothing here has been looked at on a phone. The tests check structure and class tokens; jsdom has no layout. The Settings page exists in the student, teacher and tenant admin portals (the platform admin has no chat, so no page and no item). The Marathi build flag is on in `npm run dev` and off in `npm run build` unless `VITE_CHAT_MARATHI_UI=true`.

### 16a. Change the language and see the chat change

1. Sign in as a student (for example `student@acme.edu`; the demo accounts are in the README). In the left menu the last item is **Settings**. Open it (`/student/settings`).
2. The page has one title, "Settings", one section, "Chat language", one sentence and two choices: **English** and **मराठी**, each name in its own language. The one in use is marked. Tab goes to the marked choice once; the arrow keys move to the other choice and select it at once; a focus ring is visible; each choice is at least 44 px high.
3. Choose `मराठी`. Under the choices a line says the chat language was set to मराठी. A screen reader says it once, politely, and the focus stays on the choice.
4. Open the chat (`Study Assistant`): the button, the notices and the placeholder are in Marathi. Reload the page (F5): they stay Marathi. Go back to Settings: `मराठी` is still marked. Choose `English`: the chat is English again.
5. **The chat page has no language switch.** Check the top bar of the chat page: History, the title, New chat and the three dots, nothing else.
6. **First visit.** Open the browser's developer tools, Application, Local Storage, delete the key `chat_ui_language`, reload. The default follows the phone or browser language: Marathi for `mr`, else English. The chat writes no other key (the public branding cache `app_branding_<tenant>` belongs to the branding module and holds no chat or personal data).
7. **Flag off.** Run `VITE_CHAT_MARATHI_UI=false npm run dev` (or look at a production build): Settings offers English only, marked, with no other sentence about languages.

### 16b. Each role sees its own Settings

1. **Teacher** (`teacher@acme.edu`): the last item of the Teacher Portal is Settings (`/teacher/settings`); the same page in the teacher layout. Type `/student/settings` and `/admin/settings` in the address bar: a "403" page, not the settings.
2. **Tenant admin** (`admin@acme.edu`): the last item of Administration is Settings (`/admin/settings`). `/student/settings` and `/teacher/settings` give the 403 page.
3. **Student:** `/teacher/settings` and `/admin/settings` give the 403 page. Sign out and sign in again from a saved link to `/student/settings`: a student lands on it; a student with a saved link to `/teacher/settings` lands on the chat page.
4. **Platform admin** (`/platform/login`): no Settings item and no settings page.
5. A role whose chat permission was taken away has no Settings item (the page would have nothing to show).

### 16c. What to send back

For each check: pass or fail, the phone and browser, and for a fail a screenshot. Most likely to be wrong: the focus ring on the choices in dark mode, the 44 px height on a phone, the spoken status line on a real screen reader, the sidebar item in the collapsed sidebar.

## 17. Honest empty states and the no-access page (step 6b-15)

Run this with the dev servers and the demo accounts of the README. Do not run it against data you care about: step 4 and 5 need an account without a role and a student without a class, which you create in the admin screens.

### 17a. A student with classes

1. Sign in as a student who is in at least one class. You land on the chat page. While the class list loads you see grey bars, never "You are not in a class yet".
2. The class and subject selects show your classes. Open `/student/classes`: every class is listed. Open one class: its subjects are listed.
3. Stop the backend (or switch the browser to offline) and reload `/student/classes` and `/chat`. Both show "We could not load this" with a **Try again** button, not "No Enrolled Classes" and not "You are not in a class yet". Start the backend again and press **Try again**: the classes appear without a reload.

### 17b. A student without any class

1. In the admin screens create a student account, give it the student role and do not enrol it anywhere (Enrollments).
2. Sign in as that student. The chat page says "You are not in a class yet" with one sentence and a link to the student workspace. The wording is calm: no red, no alert. `/student/classes` says "No Enrolled Classes".
3. Enrol the student in a class (admin, Enrollments), then in the student's open tab press the browser's Back and Forward (or open the chat page again). The chat page must NOT show "You are not in a class yet" with the new class a moment later; it shows the grey bars and then the class.
4. **If a student who IS in a class still sees "You are not in a class yet":** the frontend is not the cause (it only shows that text for a successful, empty answer from the server). In the admin screens check, for that exact account: Users, the account has the role `student` and NOT also `teacher` (a user with both roles is answered as a teacher and their enrolments are ignored, backlog B189); Enrollments, choose the class and look for the account in the roster (being invited or having a role is not an enrolment); and that you are looking at the same e-mail address (two accounts with similar addresses are two users).

### 17c. An account with no role

1. In the admin screens create or invite an account and do not give it a role (the admin list shows it as "Member"). Sign in as that account.
2. You land on `/no-access`: a bare page with one heading, the sentence "Your account does not have access to a portal yet. Please ask your administrator to assign you a role." and one **Log out** button. No menu, no organisation name, no e-mail address, no role name, no promise about data.
3. Type `/student/dashboard`, `/chat`, `/teacher/dashboard` and `/admin` in the address bar: each shows a 403 page whose only button is "Go to the start page" (to `/no-access`). No page says "Teacher Portal".
4. Press **Log out**: you are on the login page. Sign in as a student: you land on the chat page, not on the no-access page.
5. Give the account a role in the admin screens, then sign in again: it lands on that role's page. Open `/no-access` by hand: you are sent to your own page.

### 17d. A teacher opening a student URL, an admin opening a teacher URL

1. Sign in as a teacher and open `/chat`. A 403 page; its button says **Go to teacher portal** and leads to the teacher dashboard. Open `/admin`: the same button.
2. Sign in as a tenant admin and open `/chat` and `/teacher/settings`. A 403 page; its button says **Go to admin portal** and leads to `/admin`.
3. Sign in as a student and open `/teacher/dashboard` and `/admin`. A 403 page; its button says **Go to student portal** and leads to the chat page.

### 17e. The other screens (spot check)

With the backend stopped, open each of: Admin Users, Classes and Subjects, Teacher assignments, Audit log, Enrollments, Roles, Teacher My Classes, a teacher class, and the schedule pages. Each shows "We could not load this" and **Try again**, none shows its empty text ("No users found.", "No Classes Configured", "No Teacher Assignments", "No Audit Logs Found", "No Classes Available", "No lectures scheduled for today.").

### 17f. What to send back

For each check: pass or fail, and for a fail a screenshot. For 17b step 4 send what the admin screens show for that account (the roles of the user and whether the roster of the class lists them), without the e-mail address.

---

## 18. Recording a new real stream fixture (step 6b-3c)

The nine real streams in `frontend/src/features/chat/__tests__/fixtures/real/` (table in its `README.md`) are the contract tests' proof that the production client works on real wire text. To add one, or to re-record one after the backend changes the wire format:

1. **Demo data only.** Use the demo accounts and the sample documents (sections 1 to 6). Never record with a real student's account: the stream holds the answer and the source passages of real class material, and the scrubber is built for ids and file names, not for personal data.
2. **Record it.** In a PowerShell window in `frontend\`, set `CHAT_E2E_EMAIL`, `CHAT_E2E_TENANT` and `CHAT_E2E_PASSWORD` yourself (never in the command line), then:
   `node --experimental-strip-types scripts/stream_probe.ts --save --label real_my_case "your question"`
   The raw wire text is saved to `%TEMP%\real_my_case.sse.txt` (the OS temp folder), or to the folder of `--save-dir`. The probe refuses a folder inside the repository and a file that already exists. The file starts with the comment line `: SAMPLE DATA ONLY`.
3. **Check what it is.** Open the file in an editor (it is short): the last event is `done` with the outcome you wanted, or `error` with the code you wanted. A recording made while a provider key was wrong or the backend was half started is a stale recording: do not use it.
4. **Scrub it.** Add the new row to `REAL_FIXTURES` in `scripts/scrub_sse_fixture_lib.ts` (name, raw file, outcome or code, language, date), then:
   `node --experimental-strip-types scripts/scrub_sse_fixture.ts my_case [--from <folder of the raw file>] [--slug <a tenant slug in the text>]`
   It reads only the files named in that table, from outside the repository, and writes `my_case.sse` into the fixtures folder. It prints numbers only: how many ids, e-mails, tokens, file names and slugs it replaced. It refuses anything that is not an event stream, a result over 6 KB, a value it cannot clean safely, and a fixture that already exists. `all` does the nine at once and writes nothing if one is refused.
5. **Look at the result.** `git diff --no-index` the raw and the scrubbed file, or just read the scrubbed one: only ids, and where they were, an e-mail, a token, a file name or a tenant slug may differ from the raw file. Answer text and citation text are kept as recorded.
6. **Register it.** Add the row to `REAL_TABLE` in `src/features/chat/__tests__/realFixtures.ts`, to the table in the fixtures `README.md`, and its expectations to `WANT` in `real_stream_contract.test.ts` and `SCREEN` in `real_stream_page.test.tsx`. Then `npm test` (the guard `real_fixture_guard.test.ts` checks every file of the folder: no e-mail, token, real id, file name or tenant slug; under 6 KB; it parses as a stream) and `node node_modules/vitest/vitest.mjs run src/features/chat/__tests__/real_stream_page.test.tsx`.
7. **Never commit a raw recording.** Delete the `.sse.txt` file from the temp folder when you are done. `git status` must show only the `.sse` fixture, the README row and the test rows.

To check that the replay tests still catch what they should, run `node --experimental-strip-types scripts/mutation_6b3c.ts` (break and restore, about 90 seconds; it refuses to start unless the replay suites are green).

---

## 19. Automated browser flows against a mock API (step 6b-12b)

From 6b-12b a browser suite does part of what sections 11 to 17 ask you to do by hand. It runs **Chromium only**, against a **local mock API** (Node `http`, 127.0.0.1) and the Vite dev server. No backend, no database, no Docker, no LLM, no network. The mock plays the committed real stream recordings (`frontend/src/features/chat/__tests__/fixtures/real/`) with fake ids, plus a few derived streams (see the backlog note on B201).

### 19a. Run it

From `frontend\`, once: `npx playwright install chromium` (about 125 MB, kept in the Playwright cache, nothing in the repository). Then:

```
npm run test:e2e                                     # all flows, both projects (about 2 minutes)
npx playwright test -c playwright.mock.config.ts --project=desktop i_double_tap     # one flow
npx playwright test -c playwright.mock.config.ts --project=phone                   # the phone project only
```

The config starts the mock on port **8199** and Vite on port **5199** (both fixed, `--strictPort`; if a port is busy the run stops with a message, free it). Vite is pointed at the mock with `VITE_DEV_PROXY_TARGET`, so `vite.config.ts` needs no edit. The page opens at `http://acme.localhost:5199`; the tenant is the first label of the host.

Projects: **desktop** (1280 x 800) runs every flow except the ones tagged `@phone-only`; **phone** (390 x 844, touch, device scale factor 2) runs the flows tagged `@phone` or `@phone-only` in the test title (a, d, e, h, i).

What makes a test fail on its own, in every flow: any console error or warning, any uncaught page error, any request to a host that is not this machine (such requests are blocked and counted), and any request the mock does not know (it answers a loud 501 and lists it). Exceptions are written down in `e2e/support/guardRules.ts` (the 401 of the boot probe and an HTTP status a test provokes on purpose and declares; since 6b-12d no warning is let through, backlog B198).

### 19b. When a test fails

Failed tests keep a trace, a screenshot and a video in `frontend\e2e-results\artifacts\<test folder>\` (git-ignored; never commit them). Open the trace: `npx playwright show-trace e2e-results/artifacts/<test folder>/trace.zip`. The HTML report is in `e2e-results/report` (`npx playwright show-report e2e-results/report`). The mock prints a line `[mock-api] 501 NOT MOCKED: GET /api/v1/...` for every route it does not know: add the route to the table in `e2e/mock-api/server.ts` (fake data only) or fix the page.

### 19c. Writing or changing a flow

- Helpers: `e2e/support/ui.ts` (sign in by cookie or by the real form, choose a scope, ask, open the chat). Fixtures: `e2e/support/fixtures.ts` (`mock` resets the mock before each test and checks the unmocked list afterwards; `guard` is automatic).
- Steer the next answer with `mock.plan({ stream: "answered_en", delayMs: 40 })`. A plan can also set `http` (a status, `code`, `retry_after_seconds`), `stallAfter` (events before the stream goes quiet), `cutAfter` (events before the connection ends in the middle of an event) and `storedAfterCut` (`"interrupted"` or `"pending"`).
- Time: use the page clock (`page.clock.install()` then `fastForward` in small steps) for the 30 s stall watchdog, the poller and the 429 countdown. Do not use `waitForTimeout` for waiting on the app.
- Users of the mock (all fake, password `mock-password-not-real`): student, a second student, teacher, tenant admin, and an account with no role.
- Control routes of the mock: `/__mock/health`, `/reset`, `/plan`, `/default-plan`, `/log`, `/unmocked`.
- The node tests of the suite itself (`e2e/__tests__`, part of `npm test`) check the guard rules, the mock (it is started on a free port) and the source rules (no outside host, loopback only, recordings ignored).
- `npm run test:e2e` (full) runs in CI nightly and by hand, and `npm run test:e2e:smoke` (the `@smoke` tests) on every push to main and pull request, in `.github/workflows/frontend-e2e.yml` (step 6b-12d; backlog B207). The console check has no allow-list any more: any console warning or error fails a test.

### 19d. What is still manual (after 6b-12c)

Flows a to p of `frontend/e2e/flows` assert, against the mock, everything in sections 11 to 17 that does not need the real backend, a real phone, real time, a second browser or a screen reader. Sections 11 to 17 above stay as the full wording of each check; **this table lists only what the browser suite does NOT do**. Whatever the suite proves, it proves against the mock: the bytes of a real stream through the real proxy and the real backend are still yours to check (section 12 and `scripts/sse_check.ts`).

Done by the suite, not on this list any more: sign-in landing (11.4); the pickers and their 44 px (11.8); answered, refusal, retracted draft, passages-only, Stop, double click (12.2 to 12.6, 12.8); the 429 countdown, the daily limit and the polling after a cut connection (13.6, 13.8, 13.12, 13.13); History, open, New chat, delete, thumbs, the other student's empty History (14.5, 14.6, 14.10, 14.16, 14.17, 14.20, 14.25 to 14.28); choosing a language and keeping it (16.1 to 16.4); the no-role account, the 403 pages and the Preview (17c, 17d for the student, `/preview/chat`); the failing class list (17a, a 500 from the mock); and, new in 6b-12c, the accessibility checks of section 19f (axe scan in both themes, keyboard and focus, headings and landmarks, what the live region says, reflow at 320 px and at 200 % zoom, text spacing, touch targets, reduced motion).

| Check | What is left for a person |
|---|---|
| 11.5, 11.6 layout and keyboard on a real phone | how it looks and feels; the on-screen keyboard and iPhone Safari (the browser suite only shrinks the window) |
| 11.7 typing, counter, 501 characters, Marathi keyboard | a real phone keyboard (the counter and keys are component tests) |
| 11.9 skip link, 11.10 "Ask about this class" | by hand |
| 12.1 timetable answer | what the hidden status text sounds like |
| 12.6 Stop | the stored `cancelled` row in the database |
| 12.7 sending while offline | by hand |
| 12.9 second tab, 12.10 token expiry | by hand |
| 12.11 logout during a stream | that the stream request was cancelled |
| 12.12 scrolling, Jump to latest | by hand |
| 13a, 14a, 15a the labs | a look at the lab pages (the dark theme and reduced motion of the real page are automated) |
| 13.7 a screen reader says the countdown once | **listen with a real screen reader** (the suite proves what is written into the live region, not how a reader speaks it) |
| 13.9, 13.11 leave the page or log out during a countdown; a second tab | by hand |
| 13.10 coming back after the phone slept | real tab visibility |
| 13.14 to 13.16 new question while polling, visibility, 409 | by hand |
| 14.7 paging beyond 20 chats, the cap of 100 | by hand (the mock holds two chats) |
| 14.8 History offline, 14.9 Marathi History | by hand |
| 14.11, 14.13 to 14.15 follow-up, deep link, other account's chat, offline open | by hand (unit and component tests cover them) |
| 14.12 a stored cut or refused chat | by hand |
| 14.18 New chat while answering, 14.21 to 14.24 slow or failing delete, no delete while writing, Back | by hand |
| 14.27 changing feedback after saving | by hand (one PUT is automated) |
| 14.29 the feedback comment never in an address | by hand |
| 15b the counter after 400 characters; the screen reader | by hand |
| 16.5 the chat page has no language control | a look |
| 16.6 first visit default, 16.7 flag off | by hand |
| 16b Settings for the other portal pairs and the platform admin | by hand |
| 17b a student without a class (the mock has none) | by hand |
| 17c.5 a role assigned later | by hand |
| 17d the teacher's and the admin's 403 buttons | by hand |
| 17e other screens with the backend stopped | by hand |
| Zoom 200 % in a real browser (the suite imitates it with a 640 x 400 window) | one look at `/chat`, History and Settings |
| A real phone check (owner), the Marathi label review (owner) | on the owner's list, see the exit checklist in `docs/phase6-plan.md` |
| Tenant colours | a school's own primary colour can break contrast; the suite scans the mock school's colours only (backlog B206) |

### 19e. Results of 6b-12b and 6b-12c

Counts, versions and findings are in `docs/phase6-plan.md` (build records 6b-12b and 6b-12c, "Phase 6b complete") and `docs/backlog.md` (B198 to B206).

### 19f. The accessibility checks (step 6b-12c)

Flows k to p of the same suite (`npm run test:e2e`, both projects):

| Flow | What it checks |
|---|---|
| k `k_axe` | axe-core with WCAG 2.0, 2.1 and 2.2 A and AA and the best-practice rules, colour contrast on, on login, chat (empty, typed, thinking, streaming, answered with chips, Sources open, menu, error, 429), History, the delete dialog, Settings, `/no-access`, the 403 page, the student classes list (with data, empty, failed), the teacher and the admin preview chat and one admin table page; the chat states again in the dark theme. A planted violation shows the scan can fail. The only finding it lets through is B202, by rule and markup (`e2e/support/a11y.ts`). |
| l `l_keyboard` | Tab order equals the page order, every stop is on screen and shows a focus ring, Send, Stop, History and the chips are reachable, the Sources panel (inline: no trap, focus moves to the source), the delete dialog (focus on Cancel, Tab stays inside, Escape cancels, focus returns), the menu, the phone drawer, the radio group with the arrow keys, no keyboard trap on ten pages. |
| m `m_semantics` | one h1, no skipped heading level, one main, one navigation, on every scanned page; the live region says Thinking once and then the result, never a token; chip names; every button, link and field has a name; `lang` of a Marathi answer and of the Marathi chat labels. |
| n `n_reflow` | no sideways scroll and nothing cut off at 320 px and at 200 % zoom (640 x 400); the WCAG text-spacing values applied. |
| o `o_targets` | every control in the chat on the phone project is at least 44 x 44 px; the chip's hit area. |
| p `p_motion` | with reduced motion nothing runs for ever in the thinking and streaming states. |

When one fails, the message names the rule, the impact and the element; for axe, `npx playwright show-trace` on the kept trace shows the page. Dark theme: the app has one (`dark` class on `<html>`, chosen from `prefers-color-scheme` when nothing is stored); the scan switches it on with the browser's colour scheme.
