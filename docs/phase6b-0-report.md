6b-0: Student chat frontend, planning report
I changed no files, ran no tests and made no provider calls. I did not read .env or any key. The only sources were the docs, the frontend, and a few read-only looks at backend code to confirm contract details.

1. What already exists and what we must build
1.1 Reuse
Need	Reuse	Notes
Layout and nav	AppShell, Sidebar (items carry a permission field), PageHeader, ForbiddenState, NotFoundState, guards in features/auth/guards.tsx	AppShell is h-dvh overflow-hidden, and <main> scrolls with the footer inside it. A chat needs a pinned composer and an inner scroll area, so this is a gap (G18).
UI kit	Button, Badge, Card, Alert, EmptyState, Skeleton, Spinner, Select, Modal (bottom sheet on mobile, focus trap), ConfirmDialog, Toast, useScrollLock, useFocusTrap	The history sheet, delete confirm and sources sheet can all use these.
Auth and tenant	useAuth, usePermission().can("chat:use"), getTenantSlug(), getAccessToken()	The JWT holds permissions. Role routes are StudentRoute, TeacherRoute and so on.
Server state	TanStack Query (retry: 1, refetchOnWindowFocus: false)	Right for conversations, history and /me/classes. The stream itself is not a query.
Class and subject picker	academicApi.getMyClasses() (/me/classes, type MyClassItem with subjects)	Same data for student and teacher.
API pattern	createXApi(axiosInstance) factory plus Zod schemas plus a pure error mapper plus a drift test (features/documents/*)	Copy the structure, not validateResponse (see 1.3).
Untrusted-text pattern	TestSearchPanel.PassageText: plain text children, whitespace-pre-wrap break-words. Source-guard tests (student_isolation_source.test.ts). ESLint ban on dangerouslySetInnerHTML with its own test	The ban extends naturally to the chat feature.
Theming	Tailwind semantic tokens driven by branding CSS variables. useBranding().branding.display_name	Chat must use tokens only. No hex colours and no inline style= (check:styles).
Tests	node --test --experimental-strip-types (explicit file list in package.json), Vitest + jsdom + Testing Library + user-event (npm run test:components, runs in CI), Playwright (local only)	Details in section 3.
1.2 Build (new)
features/chat/ with these parts:
Pure core (no React): sse/parseSse.ts, turn/reducer.ts, turn/idempotency.ts, render/ (markdown and maths to an AST), i18n/{en,mr}.ts, and errors/chatErrors.ts (code to bilingual text and action).
API: api/chatSchemas.ts (Zod), api/chatApi.ts (axios routes: conversations, history, feedback), and api/streamClient.ts (fetch-based stream).
Hooks: useChatTurn, useConversations, useHistory, useCountdown.
Components: ChatPage, ScopePicker, Composer, MessageList, AssistantMessage, SafeText (renderer), SourcesPanel, OutcomeNotice, LimitBanner, HistorySheet, FeedbackControl.
Shared changes:
Export a single-flight refreshAccessToken() from src/api/client.ts for the stream client. Plan 6b-1 requires this, and it touches code every page uses.
An AppShell full-height variant.
Routes, a sidebar entry and a replacement for the "Phase 6 (Coming Soon)" card in StudentClassDetailPage.
The StudentPlaceholders.test.tsx expectations need a deliberate update.
A dev-only render lab route (import.meta.env.DEV) for checking rendering by eye.
1.3 Existing behaviour that would bite us
validateResponse (documents and timetable) does console.error(..., "Payload received:", data) in dev. Copied as is, that logs answer text to the console. Chat needs its own validator that logs nothing.
ErrorBoundary runs console.error(error, errorInfo) in dev and shows error.message. A render error inside the maths renderer (KaTeX parse errors quote the TeX) would leak answer text. Catch renderer errors locally and never rethrow content.
logout() does not clear the TanStack cache, and there is no queryClient.clear() anywhere. On a shared school PC the next student could see the previous student's cached chat list in the same SPA instance. Chat queries must be keyed by user id and removed on logout.
vitest.config.ts only includes src/**/*.test.tsx. .test.ts files run through the explicit package.json list, and a forgotten file is silently skipped.
2. Proposed steps
All steps are Sonnet 5.5 medium unless noted, and each ends with something that runs. Before 6b-1, the CLAUDE.md line "Frontend/ may be edited for Phase 5f" must be updated (Q10 is decided, and the plan says to do it when 6b-1 starts).

6b-1 Pure core: SSE parser, event schemas, turn reducer. No UI and no network.

Files: sse/parseSse.ts, turn/reducer.ts, api/chatSchemas.ts, plus a package.json test list guard.
Tests: node:test (section 3). Owner check: npm test is green. Nothing visible yet.
6b-2 Chat REST client, error table, drift guard.

Files: api/chatApi.ts (axios factory: conversations create/list/get/delete, history with before, feedback put/delete), errors/chatErrors.ts, api_drift_phase6 test that reads docs/api/phase6.md like apiDriftCheck.ts does for phase 5.
Tests: fake axios adapter (as in documentsApi.test.ts), the error mapper for every code in §5 (en and mr), and drift against the doc.
Owner check: none by eye. The drift test fails if the doc and the code disagree.
6b-3 Stream client (fetch).

Scope: streamClient.ts with these pieces:
POST with Bearer, X-Tenant-Slug, Accept: text/event-stream, and an AbortController.
A 401 before the stream refreshes once through the shared single-flight (this is where refreshAccessToken is extracted from client.ts).
A stall watchdog.
A pure "retry decision" function (section 2.1).
Tests: node:test with a fake fetch returning new Response(ReadableStream). The refresh cases from plan 6b-1 apply: expired token gives one refresh and one retry, two parallel streams give one refresh, a failed refresh logs out with no loop.
Owner check: none by eye. An optional dev command, node scripts/stream_probe.ts, prints events from the real backend.
6b-4 UI labels in two languages and Devanagari typography.

Scope: i18n/en.ts and i18n/mr.ts typed to the same keys, a useChatLabels() hook, and a language switch (persisted as a language code only). lang is set on chat containers from meta.language or message.language (omitted for unknown). CSS for :lang(mr) with a generous line-height and a Devanagari fallback stack. A script prints all Marathi labels as one review table.
Tests: key parity (same keys, none empty), plus a placeholder-parity test for {n} style slots.
Owner check: render-lab page in English and Marathi.
6b-5 Safe text renderer: markdown and maths. Highest risk. Use Sonnet 5.5 high, then a separate /code-review high pass. It splits into two sub-steps.

6b-5a is the pure parser to an AST (markdown subset plus maths segments) with the hostile corpus.
6b-5b is the React renderer, the maths spike (Q2) and the render lab.
Owner check: the render lab shows sample answers (bold, lists, code, \( x^2 \), \[ ... \], a half-open formula, Marathi, <script>, javascript: link, image markdown). The owner opens it on their own phone.
6b-6 Chat page without streaming.

Scope: route /chat and /chat/:id (Q6), ScopePicker (class then subject from /me/classes), create conversation, history load, composer (500-char counter, trimmed, Enter to send, Shift+Enter for a newline). Sidebar item. The student class-page placeholder is replaced by a link. Query keys carry the user id and are cleared on logout.
Tests: component tests (picker, composer limits, a 404 history removing the conversation per contract 11.5).
Owner check: log in as the demo student at http://acme.localhost:5173/login, pick Class 10-A and Mathematics, and see a stored conversation after refresh.
6b-7 Streaming turn. useChatTurn wires the reducer and the stream client.

Scope:
Live answer, Stop (abort), and replace swap.
Outcome notices: truncated (cut short), refusals, fallback, schedule.
Stream error states, interrupted and pending handling, and aria-live.
The retry matrix (2.1).
Tests: Vitest with fake fetch streams, plus a replace test (no old text left in the DOM).
Owner check: ask a real question against Groq, press Stop, ask a schedule question ("When is my next lecture?", no model), and ask a nonsense question for the fixed refusal.
6b-8 Citations and sources panel.

Scope: [S#] chips from the answer text only, matched against citations[].label. A sources sheet (bottom sheet on a phone) shows title, "Page 3 / Slide 5 / Section", heading path and snippet as plain text. For fallback_retrieval_only and budget_retrieval_only the sources open by default, because the answer text is only a sentence plus [S1] [S2] [S3] and the passages exist only in citations.
Tests: a snippet containing [S3] creates no chip. A label with no citation stays plain text. No identifier such as document_id or score appears in the code (source guard).
Owner check: tap chips and open sources on a phone width.
6b-9 Limits and capacity UX.

Scope: useCountdown from retry_after_seconds. A calm banner per 429 code. A disabled composer with a visible countdown that never shows an endless spinner. Pending-row polling after a 409 (G10). chat_busy, chat_disabled and service_unavailable states. A stream stall shows "reconnecting" and then "interrupted".
Tests: Vitest fake timers.
Owner check, no Groq cost: ask 7 schedule questions inside a minute. The 6 per minute limit applies to schedule questions too, so the countdown appears.
6b-10 History, new chat, delete, feedback.

Scope: history list sheet, "New chat", delete with confirm, thumbs up/down with an optional comment of at most 500 characters, and resume of a stored conversation.
Tests: feedback upsert and delete, and reload persistence via history.
Owner check: rate an answer, reload, and delete a chat.
6b-11 Proxy and README (needs an owner OK to edit README.md, and vite.config.ts for a VITE_PROXY_TARGET override).

Scope: scripts/slow_sse_server.mjs emits an event every 500 ms with one : ping. A check runs through the Vite proxy and fails if the first event arrives only after the last. The README "SSE behind a proxy" checklist (plan 8.7 and 8.8): buffering off, no gzip on text/event-stream, read timeout above 60 s, Host preserved, X-Accel-Buffering honoured.
Owner check: run the script and read the timestamps.
6b-12 Teacher and admin preview, e2e, accessibility pass, record. Use Sonnet 5.5 high for the a11y part.

Scope: preview entry on the teacher class page (own pairs only, Q8 decided). Playwright flows that need no Groq (schedule answer, not_found refusal, 429 countdown, cancel). Keyboard and screen-reader pass. Build record in phase6-plan.md.
Owner check: walk through on a phone with Marathi.
2.1 Idempotency matrix (one rule, tested as a table)
The brief says "cancel and retry reuse the same client_request_id". The contract (§7, §9) is narrower, and the UI must follow it:

Situation	Same id?	Result
Connection died before any response, double click, second tab	Same	Server answers the first request, or a 409 with message_id and outcome.
HTTP 429 / 503 / 422 before the stream (nothing was stored)	Same after the countdown	Safe, because limits run before the question is stored.
409 duplicate_request	Same, send nothing	Reload history and show the stored row. If it is pending, poll (it turns interrupted after 120 s).
Abort (Stop)	Keep for a resend only	The stored row is cancelled with partial: true. A resend gives a 409, so show the stored partial.
"Ask again" after interrupted, cancelled, stream error, or refused	New id	A new turn, so the question shows twice in history. This is what the contract says.
3. Test strategy
3.1 What exists and what is missing
Exists:
node:test with strip-types. It runs .ts only: no JSX, no @/ alias, no import.meta.env, and relative imports need a .ts extension.
Vitest with jsdom, Testing Library and user-event for .test.tsx.
Playwright, local only.
check:styles and the ESLint ban on dangerouslySetInnerHTML.
Node 22 has fetch, Response, ReadableStream, TextDecoder and AbortController, so no new dependency is needed for fake streams.
Missing:
Any accessibility tooling (no axe). Proposal: axe-core run inside Vitest for components, and optionally @axe-core/playwright (new dependencies, Q5).
A guard that every *.test.ts is in the package.json list.
A stream-fixture helper that splits a wire string at every byte offset.
Any CSP or MathML test environment. jsdom has no MathML layout, so we assert the DOM tree only, and real rendering is a by-hand device check.
3.2 Unit tests (node:test)
SSE parser
Split chunks at every byte offset, including inside a multi-byte Devanagari character (a TextDecoder with stream: true is required).
CRLF, lone CR, and \n\n split across chunks.
A partial line at the end of the stream is discarded without a crash.
: ping and comment lines are ignored.
An unknown event name is ignored. A missing event: line defaults to message and is ignored. data: with and without a space.
Bad JSON in data: is a protocol error, not an exception.
A stream that ends with no done or error gives "interrupted, reload history".
Oversized event guard (a hostile or buggy proxy).
Reducer (table-driven)
meta, token*, done.
replace before tokens, after tokens, and with no tokens at all.
error after meta, with partial true and false.
Events after done or error are ignored. A second meta is ignored.
Abort mid-stream. Abort before meta.
Unknown outcome string: render as a plain answer plus a generic notice, never a crash.
citations whose label does not appear in the text.
Reuse of client_request_id: the 2.1 matrix, using a fake fetch call log.
Error mapper: every HTTP and stream code from §5, in en and mr. No server English text is shown for HTTP errors. Missing or negative retry_after_seconds falls back to the header and then to a default.
Countdown: pure function, Vitest fake timers.
Source guards
Chat code has no dangerouslySetInnerHTML, innerHTML, insertAdjacentHTML, outerHTML or document.write.
Chat code has no console.*, no localStorage or sessionStorage writes of text, and no provider, model_key, document_id or file-name identifiers.
An ESLint rule extended to innerHTML assignment in features/chat.
3.3 Rendering tests (Vitest)
Hostile markdown:
<script>, <img onerror>, <iframe>, <svg onload>, <a href="javascript:...">.
[x](javascript:alert(1)), [x](data:text/html,...), ![](https://evil/x.png).
Entities (&lt;script&gt;), </p><script>, markdown inside HTML, and RTL override characters.
Assert the container has no img, a, script, iframe, svg, style, link, form, input, button created by the text, and that no network request is made.
Plain <div> and JSX in course code blocks shows as text.
Hostile maths:
\( <img src=x onerror=alert(1)> \).
\href{javascript:...}{x}, \url, \includegraphics, \htmlClass, \style.
\def\a{\a\a}\a, 10,000 nested braces, a 1 MB formula, and 5,000 formulas in one answer.
Each must fall back to literal text within the caps. No exception leaves the renderer, and no console output occurs.
Streaming maths: every prefix of a sample answer renders without throwing. An unclosed \( shows as literal dimmed source until closed. Completed blocks keep a stable identity, so no remount or flicker.
Replace: after a replace, none of the old text exists anywhere in the DOM (textContent, aria-live region, selection and copy). Check getSelection() after select-all.
Accessibility:
axe has no violations on the composer, the message list, the sources sheet and the limit banner.
Focus moves into the sources sheet and returns on close.
Keyboard: Enter sends, Escape closes the sheet, Stop is reachable.
44 px touch targets (class check).
The aria-live="polite" region is throttled (announce on done or on a timer, not every token).
Reduced motion is respected.
Privacy: while running every test, assert console.* was never called with a string containing the question or answer canary.
3.4 Manual run against the real backend
docker compose up -d, start the backend with chat on (the owner's .env) and the worker. The sample document and the runbook are in docs/dev-e2e-chat.md. Then npm run dev in frontend/.
Open http://acme.localhost:5173/login and use the demo student from README.md.
No-cost cases you can trigger on demand:
The schedule question "When is my next lecture?".
A nonsense question for not_found.
7 schedule questions in a minute for the 429 countdown.
A second browser tab asking while one streams, for chat_stream_in_progress.
Stop mid-answer.
Kill the backend mid-answer for interrupted.
Outcomes you can trigger with admin settings (PATCH /admin/chat/settings):
allowed_llm_providers: [] gives fallback_retrieval_only.
daily_token_budget: 1 should give budget_retrieval_only (not verified by me).
chat_enabled: false gives the chat_disabled state.
Cases you cannot trigger reliably with real Groq (truncated, replace, a stream error with partial, maths): use the render lab fixtures and unit tests. Near-topic questions ("Explain Angular routing" against React material) sometimes trigger refused_by_model.
DevTools throttling ("Slow 3G") is a rough check that nothing buffers. The 6b-11 script is the real check.
4. Gaps and conflicts
Backend and docs are not changed. Gaps go to the backlog with a proposal.

#	Finding	Proposal
G1	Brief facts 1 and 9 vs the code. Dev tenant resolution is *.localhost (acme.localhost:5173), not {slug}.platform.local. getTenantSlug() order is *.localhost, then any host with more than 2 labels (first label), then ?tenant=, then localStorage, then default acme. The Vite proxy has changeOrigin: false, so the backend sees the browser's Host. allowedHosts is only .localhost, so acme.platform.local:5173 is blocked by Vite. Plain localhost:5173 works through X-Tenant-Slug.	A developer uses http://acme.localhost:5173 (no hosts-file edit) or http://localhost:5173/login?tenant=acme. The stream client must send X-Tenant-Slug itself, as axios does. Safari support for *.localhost is unverified.
G2	Retry-After is not readable cross-origin. CORS expose_headers is only X-Request-ID. Same-origin through the Vite proxy is fine. A production setup with VITE_API_URL on another origin would not see the header.	Read retry_after_seconds from the body first and the header second. Backlog: expose Retry-After in CORS (a cheap backend change).
G3	Brief fact 4 vs contract §7 and §9. See the matrix in 2.1. "Cancel and retry reuse the same id" is only right for a resend of an unstored request.	Follow the contract. Test the matrix.
G4	Plan 8.4 vs contract §5. Plan says search_* is a 503 before the stream and an error event after. The contract says retrieval failures are never a 503 before the stream.	Contract wins. The UI maps both forms to the same state, defensively.
G5	"Plain text only" vs markdown. Contract §1 and §11.10 say untrusted text is plain text and never HTML. Plan 5.6 and the brief want markdown. These are reconcilable: markdown becomes React elements, never HTML strings.	Backlog: reword the contract line.
G6	Links. Plan 5.6 says no clickable links, links shown as plain text. The brief says "sanitised links".	Links as plain text, non-clickable (Q3).
G7	KaTeX emits HTML. ESLint forbids dangerouslySetInnerHTML, and KaTeX output carries inline style attributes. index.html already has an inline script, so a strict CSP is not in place yet, but KaTeX HTML would force style-src 'unsafe-inline'.	See Q2.
G8	Fallback outcomes. Contract §4.5 says "the text is the best passages". The code builds the text as the fixed sentence plus [S1] [S2] [S3], and the passages are the citations. Only 3 streams are recorded in the contract (answered, replace, error).	Show sources open by default. Backlog: recorded streams for fallback, truncated, not_found, schedule, clarify, and a done after replace.
G9	No bot-name setting (B110). The system prompt names the bot "Study Assistant".	UI title is the localised "Study assistant" plus the tenant display_name from branding. Not a blocker.
G10	UI language source. No API gives the tenant default language or enabled languages (CHAT_LANGUAGES is not in any response). meta.language is per question. Marathi labels need native review.	UI language is a user switch persisted as a code, defaulting from navigator.language. Marathi hidden by default via a build flag until sign-off (Q4).
G11	Pending rows. "Wait and reload" has no interval. It is also unverified whether GET .../messages is rate limited. There is no single-message route.	Poll 2 s then 5 s, stop when not pending (the server flips it at 120 s). Ask before relying on it.
G12	subject_id null. The contract allows it, which searches all subjects of the class. Plain unscoped questions raise B108 near-topic risk.	Require a subject in v1 (Q7).
G13	AppShell is not chat-shaped (G18 in 1.1).	Add a full-height variant in 6b-6.
G14	Languages in data. language can be en, mr, hi or unknown. There are no Hindi UI labels.	hi content renders with lang="hi". Labels fall back to English.
G15	Student placeholder. StudentClassDetailPage has a "Phase 6 (Coming Soon)" card pinned by a test.	Replace the card and update the test deliberately, not by weakening.
G16	Shared token refresh exists only inside the axios interceptor.	Extract refreshAccessToken(). Test that axios behaviour is unchanged.
G17	Stall detection. The server sends : ping every 15 s and cuts at 60 s.	If no byte for 30 s, abort and treat as interrupted. Hard client cap at 70 s.
G18	Text caps. The server caps an answer at 8,000 characters, and a question at 500 after cleaning.	The renderer refuses markdown parsing above 20,000 characters and shows plain text. The composer limits to 500.
5. Rendering design (items 3 and 6 of the brief)
Markdown: a small pure parser (about 300 lines, my recommendation over react-markdown) to a plain-data AST. It supports paragraphs, **bold**, *italic*, inline code, fenced code, -/*/1. lists, headings (flattened), and blockquotes. Everything else is shown as literal text. Links show their text, and images show their alt text and nothing else. No element ever receives an attribute from the input, so there is nothing to sanitise. This also keeps the dependency list short. react-markdown is the alternative if the owner prefers a maintained library, but then maths still needs the same pre-pass, because \( is a markdown escape and _ and * would be mangled inside formulas.
Maths: extract \( ... \) and \[ ... \] first, then render markdown on the rest. Do not support single-dollar maths (currency in Indian classes would break). Code spans and fences are protected from the extractor.
Maths engine (Q2): KaTeX in output: "mathml" mode (or Temml), then convert the result to React elements through an element and attribute allowlist (math, mrow, mi, mo, mn, msup, msub, mfrac, msqrt, mtext, mtable and similar). No innerHTML at all, so it passes the existing lint ban. No KaTeX CSS or font files and no inline styles, so it is compatible with a strict CSP. Settings: trust: false, strict: "error", maxExpand and maxSize capped, no custom macros, and a try/catch that falls back to the literal TeX as text and never logs it.
Half-streamed formulas: the parse is a pure function of the text so far, run at most once per animation frame. A completed formula is memoised by its TeX string, so KaTeX does not rerun per token. An unclosed \( or \[ shows the raw source dimmed until it closes. An unclosed ** stays literal until closed. An open code fence already renders as a code block.
replace without flicker: the answer is one keyed block. On replace the reducer sets the text in a single state update, so there is one render and no intermediate state. Old text is never kept in a hidden node, and the live region is cleared before the new text is announced.
Devanagari: system fonts first (Noto Sans Devanagari on Android, Nirmala UI on Windows, system on Apple), line-height about 1.7 under :lang(mr), lang on each message container, overflow-wrap: anywhere, no letter-spacing and no text-transform on Devanagari. Self-hosting a font is only worth it if the device check shows missing or ugly glyphs.
Marathi labels: one file, i18n/mr.ts, with a script that prints a key / English / Marathi table for the reviewer. Server texts (replace.text, stream error.message, history content) are shown as received. HTTP errors only have English text from the server, so their display text comes from our own bilingual table keyed by code.
6. Open questions for you
Markdown engine. Own subset parser, or react-markdown plus the maths pre-pass? Recommend the own parser (no HTML path, small, easy hostile tests).
Maths approach. MathML-only output converted to React elements (no innerHTML, no CSS or fonts), or KaTeX HTML rendered into a ref, which needs an owner-approved ESLint exception and unsafe-inline styles? Recommend MathML-only, decided after a spike in 6b-5b that you check on your own phone. This also needs approval for one new dependency (KaTeX or Temml, exact version checked at install time; I did not look at current versions).
Links in answers. Plain text, not clickable, per plan 5.6? Recommend yes.
Marathi UI before the native review. Ship the mechanism, but hide the Marathi labels by a build flag until sign-off? Recommend yes. This matches the written pilot gate for server texts.
New dev dependencies. axe-core for component a11y tests, optionally @axe-core/playwright? Recommend axe-core only.
Route and nav. One /chat for students, teachers and admins (permission chat:use), or role-prefixed routes like /student/chat? Recommend one /chat.
Subject. Require class plus subject in v1, and no "all subjects" option? Recommend required.
Edits outside frontend/. OK to edit README.md (SSE checklist, dev hosts) in 6b-11, vite.config.ts (proxy target override), the CLAUDE.md Phase 5f line, and add backlog entries from section 4? Recommend yes.
Replace the student class-page "Coming Soon" card with a link to the chat and update its pinned test deliberately? Recommend yes.
Feedback buttons. Show thumbs on answered, truncated, fallback and refusal messages, and hide them on schedule answers and errors? Recommend yes.
Browser storage. No drafts, questions or answers in localStorage or sessionStorage (chat code writes the UI language code only; since 6b-12c the branding module may also cache PUBLIC branding under `app_branding_<tenant>`, B199), and chat query keys carry the user id and are removed on logout? Recommend yes.
Streaming display. Raw tokens, at most one render per frame, with no artificial typing delay? Recommend yes.
7. Risks, most serious first
Rendering untrusted text (model output, snippets, titles): markdown, maths and fallback behaviour are the main attack surface, with exfiltration by image or link as the worst case. Mitigated by the no-attribute AST, text-only links and images, allowlisted maths elements, caps, hostile tests and a separate high-effort review.
Chat text leaking on a shared device or into logs. Today's gaps: the query cache survives logout, validateResponse and ErrorBoundary can log content in dev, and KaTeX errors quote the TeX. Mitigated by user-keyed queries cleared on logout, a non-logging validator, local renderer error handling, console-spy tests and the source guards.
Duplicate or lost turns from retry, abort, 409 and 429 handling. The matrix in 2.1 is tested as a table.
Free-tier capacity makes the UI look broken. About 3 answers a minute platform-wide (B114), so students will often see fallback or 429. The UI wording, the countdown and the open-by-default sources must feel deliberate, and this needs a by-eye check by the owner.
Mobile layout. AppShell height, the on-screen keyboard (dvh and safe-area), and sheets over a scroller. Find this in 6b-6, not 6b-12.
Marathi quality and Devanagari rendering on real devices. Native review is a pilot gate, and device fonts are unmeasured.
MathML support and quality on older Android Chrome and Samsung Internet (not verified). The 6b-5b spike on real phones decides whether to fall back to KaTeX HTML.
Proxy buffering and stall handling in production. The streaming contract is sound, but nothing verifies a real reverse proxy yet. 6b-11 provides a script and a checklist only.
Touching src/api/client.ts to export the single-flight refresh affects every page. Keep the change minimal and test that axios behaviour is unchanged.
Test gaps: the explicit test file list silently skips a forgotten test, there is no a11y tooling, and jsdom cannot judge MathML layout.
Doc drift: contract §4.5 (fallback text), §1 and §11.10 (plain text) and plan 8.4 (search_* 503) disagree with what was built or with this plan. The drift test covers only what the contract states.