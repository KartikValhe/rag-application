# Frontend

React 18 + Vite + TypeScript + Tailwind. Run everything from this folder. The project README (`../README.md`) has the quick start, the ports, where the demo accounts are and the backend setup.

## What this app is

A white-label academic platform. Every school (tenant) gets its own theme, taken from its branding tokens, and is found from the host name (`acme.localhost` means the tenant `acme`).

| Role | Lands on | Does |
| :--- | :--- | :--- |
| Student | `/chat` (the Study Assistant) | Asks questions about class material, reads the timetable |
| Teacher | `/teacher/dashboard` | Timetables and documents for assigned classes |
| Admin | `/admin` | Users, roles, branding, timetables, documents |

Students land on `/chat` after login and when they open `/`. `src/features/auth/landing.ts` decides this and `landing.test.ts` pins it.

## Where chat lives (`src/features/chat`)

Contract with the server: `../docs/api/phase6.md`. Plan and build records: `../docs/phase6-plan.md`.

| Folder | What it holds |
| :--- | :--- |
| `api/` | REST calls for conversations, history and feedback; Zod schemas for every server shape |
| `turn/` | The reducer of one question and its answer, and `presentTurn` (what the screen shows) |
| `controller/` | The turn controller, its store, one-frame-at-a-time updates, polling for a stored answer |
| `stream/` | The stream client (one POST, reads `text/event-stream`), retry rules, bindings to the app |
| `errors/` | The one mapper from a server or network error to a code and a text |
| `i18n/` | English and Marathi labels, the language list, the saved choice, the Marathi build flag |
| `markdown/` | Our own small answer parser (to a tree with no attributes) |
| `render/` | Draws that tree as React elements; no HTML strings |
| `math/` | Maths as MathML through an allowlist (Temml) |
| `sources/` | The `[S1]` chips and the sources panel |
| `history/` | The conversation list, opening and deleting a conversation |
| `feedback/` | The thumbs on answers |
| `page/` | `ChatPage`, composer, class and subject picker, notices |
| `lab/` | Development-only render lab (`/dev/chat-lab`); not in production builds |

Also: `sse/` (incremental SSE parser), `session/` (clean-up at logout), `limits/` (wait countdown), `components/` (the language radio group of the Settings page).

## Commands and CI checks

CI (`.github/workflows/ci.yml`, job "Frontend Typecheck & Build", Node 22) runs, in this order: `npm run lint`, `npm test`, `npm run test:components`, `npm run typecheck`, `npm run build`. Make all five green before reporting. A second workflow, `.github/workflows/frontend-e2e.yml`, runs the browser tests (next section); it does not change `ci.yml`.

| Command | Does |
| :--- | :--- |
| `npm run dev` | Dev server on port 5173, `/api` proxied to the backend |
| `npm run build` | `tsc` then a production build |
| `npm run preview` | Serves the production build |
| `npm run lint` | ESLint on `src` plus `npm run check:styles` |
| `npm run check:styles` | No inline `style=`, no hex colours outside the theme files |
| `npm test` | `node --test` on an explicit list in `package.json`: **add a new `*.test.ts` there** (a guard fails if you forget) |
| `npm run test:components` | Vitest and Testing Library for the React components |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run e2e` | Playwright smoke tests; needs the backend, seed data and `npx playwright install chromium` once; not in CI |
| `npm run test:e2e` | The full browser suite of the chat against a local mock API (no backend, no Docker); Chromium once: `npx playwright install chromium`; ports 5199 and 8199; see `../docs/dev-e2e-chat.md`, section "Automated browser flows"; in CI: nightly and by hand (`frontend-e2e.yml`) |
| `npm run test:e2e:smoke` | Only the `@smoke` tests of the same suite (19 tests, about a minute); in CI on every push to main and every pull request |
| `npm run chat:labels` | Prints the English and Marathi labels as a review table |

### Browser tests: smoke and full

- **Smoke** (`npm run test:e2e:smoke`, config `playwright.smoke.config.ts`): the tests whose title carries `@smoke` (16 on the desktop project; 3 more on the phone project, the ones that also carry `@smoke-phone`). `e2e/__tests__/smoke_list.test.ts` fails if a tag is lost or the counts change; change its table in the same commit when you change the set on purpose.
- **Full** (`npm run test:e2e`): every flow, desktop and phone projects (13 to 30 minutes depending on the machine, backlog B210).
- Both start the mock API and Vite themselves, use one worker (the mock keeps one shared state) and fail on any console warning or error. Run from `frontend/` after `npm ci` and `npx playwright install chromium`.
- **In CI** (`frontend-e2e.yml`, read-only token, no secrets): the job "Frontend E2E Smoke (Chromium)" on every push to main and pull request (15 minute limit); "Frontend E2E Full (Chromium)" nightly (02:17 UTC) and on "Run workflow" (60 minute limit). The workflow was written in 6b-12d and had not yet run on GitHub when the Phase 6 exit checklist was written (B207). Making the smoke job a required status check is a GitHub setting (owner).
- **After a failure**: open the run on GitHub, then Artifacts at the bottom of the run page: `e2e-smoke-results` or `e2e-full-results` (kept 7 days, only on failure; mock data only). Unzip it, then `npx playwright show-trace <folder>/artifacts/<test>/trace.zip`, or `npx playwright show-report e2e-results/report`.

Development scripts (not part of the app; they use the real backend and never print secrets):
- `node --experimental-strip-types scripts/stream_probe.ts "question"`: one chat question, prints event names and timings. `--save` writes the raw stream for fixtures.
- `node --experimental-strip-types scripts/sse_check.ts "question"`: checks whether a proxy buffers the stream (see the last section).

Both read the login only from `CHAT_E2E_EMAIL`, `CHAT_E2E_TENANT` and `CHAT_E2E_PASSWORD` (there is no password option, a command line ends up in the shell history).

### Recorded stream fixtures and the scrubber

The contract tests replay nine real chat streams in `src/features/chat/__tests__/fixtures/real/` (its `README.md` lists them). A raw recording is never committed: record with `scripts/stream_probe.ts --save` (demo data only), then run `node --experimental-strip-types scripts/scrub_sse_fixture.ts <name>` (or `all`). It replaces ids, e-mail addresses, tokens, file names and tenant slugs and writes only into the fixtures folder. Never edit a fixture by hand. The browser tests play the same recordings from their mock API (`e2e/mock-api/`).

### Accessibility checks

Flows k to p of the browser suite (6b-12c, `e2e/flows/`) check: an axe-core scan of every chat screen (WCAG 2.2 A and AA plus best practice, colour contrast on), keyboard use, headings and landmarks, reflow at 320 px and 200 % zoom, 44 px touch targets on the phone project, and reduced motion. The one known finding the scan lets through is B202 (the source chip's accessible name), listed in `e2e/support/a11y.ts` and pinned by `e2e/__tests__/a11y_known.test.ts`. B202 to B206 are open in `../docs/backlog.md`.

## Design rules

Mobile first (checks at 375 px, 768 px and 1280 px). Every control is at least 44 px high and wide on coarse pointers (`@media (pointer: coarse)` in `src/styles/theme.css`). Tables become stacked cards on a phone (`Table.tsx`). Modals are bottom sheets on a phone. `npm run check:styles` (part of `npm run lint` and CI) enforces these:

- No inline `style=` props and no direct `element.style` changes. Lock page scroll with the `.body-scroll-lock` class through the `useScrollLock` hook.
- No hard-coded hex colours in components. They are allowed only in `src/styles/theme.css`, `src/features/branding/utils/tokens.ts` and `src/features/branding/types.ts`. Use the semantic Tailwind tokens, which come from the per-school branding tokens.

## Environment variables

All are read by the dev server or the build, never at run time in the browser. None is a secret.

| Variable | Effect |
| :--- | :--- |
| `VITE_CHAT_MARATHI_UI` | Marathi labels and the Marathi choice on the Settings page. Unset: **on in `npm run dev`, off in `npm run build`**. `true` or `false` wins over that. Switch it on in a production build only after the owner has signed the Marathi off |
| `VITE_DEV_ALLOWED_HOSTS` | Dev only. Extra host names Vite accepts, comma separated, for example `.nip.io` or `acme.192.168.1.23.nip.io`. Plain host names only (one leading dot allowed, at least two labels after it); an invalid entry is ignored and the start-up prints one line with its number |
| `VITE_DEV_PROXY_TARGET` | Dev only. Where `/api` goes. Default `http://localhost:8000`. Only `http(s)` to localhost or a private address; anything else is ignored with one line |
| `VITE_API_URL` | Build or dev. The API base the app calls. Default `/api/v1`, a same-origin path that the dev proxy forwards. A production build behind a proxy keeps the default |

Set one for a single run:
- PowerShell: `$env:VITE_DEV_ALLOWED_HOSTS = ".nip.io"; npm run dev`
- Bash: `VITE_DEV_ALLOWED_HOSTS=.nip.io npm run dev`

The dev proxy also reads `.env.local` (git-ignored). The proxy passes event streams unchanged: it asks the API for an uncompressed stream, marks the answer `X-Accel-Buffering: no`, and waits up to 120 s for a byte (the server's own stream cap is 60 s). `src/api/client.ts` is where the app picks its API base.

## The render lab and the phone

The lab shows every chat screen on sample data and calls no backend. Open `http://acme.localhost:5173/dev/chat-lab` (development server only).

To open the app or the lab on a phone on the same Wi-Fi, without touching `vite.config.ts`:

1. `$env:VITE_DEV_ALLOWED_HOSTS = ".nip.io"` then `npm run dev` (Bash: `VITE_DEV_ALLOWED_HOSTS=.nip.io npm run dev`). Note the `Network:` address Vite prints, for example `192.168.1.23`.
2. On the phone open `http://acme.192.168.1.23.nip.io:5173/` (dotted, the tenant `acme` as the first label). The phone needs internet DNS for `nip.io`.
3. Windows Firewall must allow Node.js on the private network for port 5173.

A bare IP address works only for the lab (it has no tenant). Full phone checklists: `../docs/dev-e2e-chat.md` sections 10 to 13.

## Chat security rules

1. The text of questions and answers is never logged and never stored in the browser. Storage rule (B199, decided by the owner in 6b-12c): chat code stores no text, and the only key it writes is the language code `chat_ui_language`; the branding module (`features/branding`) may cache PUBLIC branding only, under `app_branding_<tenant>` (display name, tagline, footer text, public support address, colour tokens, logo and favicon addresses, version: no user, e-mail address of a person, token or chat data; `src/features/branding/__tests__/storage.test.ts` pins the fields). The application shell also keeps its own three interface keys, older than the chat and unrelated to it: `tenant_slug`, `app_theme`, `sidebar_collapsed`.
2. No raw HTML, ever: answers become React elements from our own parser; no `dangerouslySetInnerHTML`, no `innerHTML`.
3. Links and images in an answer are never rendered (a link is plain text, an image shows its alt text).
4. Every error goes through `errors/chatErrors.ts`; the screen shows its fixed text, never a server message.
5. No identifier of a document, file, model or provider reaches the screen. `features/chat/__tests__/source_guard.test.ts` scans the sources for all of this.

## SSE behind a proxy

A chat answer is one long `text/event-stream` response. A reverse proxy or CDN in front of the API must not hold it back. The server sends `Content-Type: text/event-stream`, `Cache-Control: no-store`, `X-Accel-Buffering: no` and a heartbeat comment every 15 s, and ends a stream after 60 s. The checklist for the proxy (plan 8.7 and 8.8, `../docs/phase6-plan.md`):

- **No response buffering** for the API path (nginx: `proxy_buffering off;`; `X-Accel-Buffering: no` also does this for nginx). Other proxies and CDNs: switch off buffering or "response streaming" for `/api/`.
- **No gzip** (or other compression) of `text/event-stream`. The app has no compression middleware; do not add `text/event-stream` to the proxy's compressed types.
- **A read timeout above 70 seconds** (nginx: `proxy_read_timeout 120s;`). The 15 s heartbeat keeps shorter idle timeouts alive, but a timeout under the 60 s stream cap cuts answers.
- **HTTP/1.1 to the app with keep-alive** (nginx: `proxy_http_version 1.1;` and `proxy_set_header Connection "";`). Browsers may speak HTTP/2 to the proxy. On HTTP/1.1 a browser opens about six connections per origin; the server allows one stream per user, so this is enough.
- **Keep the `Host` header** (`proxy_set_header Host $host;`). The tenant is read from the subdomain. Set `TRUST_PROXY=true` on the API so client IPs come from `X-Forwarded-For`.
- No caching and no rewriting of `/api/` responses.

**Check it** with a demo account, against the proxy URL, from a terminal:

```
node --experimental-strip-types scripts/sse_check.ts "Explain everything about the sample document in detail"
node --experimental-strip-types scripts/sse_check.ts --base-url https://api.example.org --allow-host api.example.org "..."
```

The first form is the default `http://localhost:8000` (this machine only). A base URL elsewhere needs `--allow-host` with the exact host, `https`, an interactive terminal, no proxy variable in your environment, and you type the host name back after one line that names it. Nothing is sent before that. It prints no question or answer text unless you pass `--show-text`.

It prints the time to first event, time to first token, the number of token events, the longest gap and the total time, then a verdict. Exit code 0 means streaming OK, 3 buffered, 4 inconclusive, 1 the run failed, 2 refused.

| Verdict | Meaning (token events only) |
| :--- | :--- |
| `streaming OK` | At least 5 tokens, spread over 500 ms or more, and no single pause longer than 80 percent of that spread |
| `BUFFERED (all events arrived together at the end)` | At least 5 tokens, all within 300 ms of each other, the first at 1000 ms or later: the proxy held the answer back |
| `inconclusive` | Fewer than 5 tokens, everything early (a fast answer looks the same), two lumps, or a spread of 300 to 500 ms. Ask a question with a longer answer and run it again |

The numbers are written in `scripts/sse_check_lib.ts` (`THRESHOLDS`). A check through a proxy that says `BUFFERED`: look at the first three points of the checklist.
