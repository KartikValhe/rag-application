# Phase 6 API Reference: Chat (study assistant)

Written in step 6a-13d, in the layout of `phase5.md`. It is the contract between the chat backend and the chat frontend (step 6b): the routes (section 2), the request and response models (section 3), the server-sent events of one answer (section 4), the stable error codes (section 5), the limits (section 6), retry and cancel behaviour (sections 7-9), who may do what (section 10) and a list of things a client must **not** assume (section 11).

Everything here is checked by tests, not by trust:

- `tests/test_chat_api_docs.py` (fast) fails when a chat route is missing from section 2, when a documented route does not exist, when the permission of a route differs, when an error code of the code is missing from section 5 (or the other way round), when a fixed message differs, and when any example below does not validate against its Pydantic model (`app/schemas/chat.py`).
- `tests/test_chat_stream_contract.py` (database) runs real turns through the full app with a fake model. The three streams of section 4.3 and the error answers of section 5.1 are **recorded wire output**; the test compares them with a fresh recording (only ids and latency numbers may differ).

The chat tables, the retrieval and the model chain are described in `docs/phase6-plan.md`; this page does not repeat them.

---

## 1. Conventions

- Base path `/api/v1`. All chat routes need a tenant access token (`Authorization: Bearer ...`) and the permission shown in section 2. The tenant comes from the token and the host, never from the request body or a query.
- Errors keep the Phase 4/5 shape `{"detail": {"code": "...", "message": "..."}}` with a **fixed message per code** (English; the only exceptions are `permission_denied`, which names the permission, and the 401 `invalid_token`, whose text names the reason; never a provider message, a model name, SQL, a path, the question or a chunk). A few errors add fields (`retry_after_seconds`, `message_id`, `outcome`). FastAPI's own schema errors (a missing field, a wrong type, a value out of range) keep FastAPI's shape `{"detail": [{"loc", "msg", "type"}, ...]}` with status 422; branch on `Array.isArray(detail)`.
- "Not found" and "not yours" are the **same** `404 not_found` for every route, byte for byte: `{"detail": {"code": "not_found", "message": "Resource not found."}}`.
- Every response model forbids unknown fields and always carries every key (`null` when empty). A request with an unknown field is a 422.
- Timestamps are ISO 8601 UTC. Ids are canonical lower-case UUIDs.
- All text that came from a model, a document or a student (answers, questions, titles, snippets, comments) is **untrusted**: show it as plain text, never as HTML.

---

## 2. Routes

The first column is machine-read by the drift test: one row per route, `METHOD path` exactly as the application declares it.

| Route | Permission | Request | Success | Errors (besides 401 and 403 `permission_denied`) |
|---|---|---|---|---|
| `POST /api/v1/chat/conversations` | `chat:use` | JSON `ConversationCreateRequest` | `201` `ConversationResponse` | 404 (class or subject not in the caller's read scope); 422; 429 `conversation_rate_limit_exceeded`; 503 `chat_disabled`, `service_unavailable` |
| `GET /api/v1/chat/conversations` | `chat:use` | query `class_id?`, `cursor?`, `limit` (1-50, default 20) | `200` `ConversationListResponse` (own only, newest activity first) | 422 `invalid_cursor` |
| `GET /api/v1/chat/conversations/{conversation_id}` | `chat:use` | | `200` `ConversationResponse` | 404 |
| `DELETE /api/v1/chat/conversations/{conversation_id}` | `chat:use` | | `204` (hard delete: messages, citations and feedback go with it) | 404 |
| `POST /api/v1/chat/conversations/{conversation_id}/messages` | `chat:use` | JSON `MessageCreateRequest` | `200` `text/event-stream` (section 4) | before the stream: 404; 409 `duplicate_request`; 413 `file_too_large`; 422 `invalid_message`, `message_too_long`; 429 (section 6); 503 `chat_disabled`, `service_unavailable`; after `meta` every failure is an `error` event |
| `GET /api/v1/chat/conversations/{conversation_id}/messages` | `chat:use` | query `before?` (a message id), `limit` (1-50, default 30) | `200` `MessageListResponse` (oldest first within the page, with citations and the caller's own feedback) | 404 (not the caller's, or its class and subject are no longer in the caller's current read scope); 422 `invalid_cursor`; 422 (limit) |
| `PUT /api/v1/chat/messages/{message_id}/feedback` | `chat:use` | JSON `FeedbackRequest` | `200` `FeedbackResponse` (upsert) | 404 (not an assistant message of the caller); 422; 422 `comment_too_long` |
| `DELETE /api/v1/chat/messages/{message_id}/feedback` | `chat:use` | | `204` (also when there was no rating) | 404 |
| `GET /api/v1/admin/chat/settings` | `settings:manage` | | `200` `ChatSettingsResponse` (effective values; creates nothing) | |
| `PATCH /api/v1/admin/chat/settings` | `settings:manage` | JSON `ChatSettingsUpdateRequest` | `200` `ChatSettingsResponse` | 422 `invalid_setting`, `provider_not_allowed`, `token_budget_invalid`, `token_budget_above_platform_ceiling` |

The class picker reuses `GET /api/v1/me/classes` (permission `chat:use`; Phase 4). No route returns another user's conversation, to anyone: not an admin, not a teacher of the class.

**Check order of the message route** (so that probes never use up a limit): permission (403) → chat switched off for the tenant (503 `chat_disabled`) → conversation is the caller's (404) → the caller's current read scope still reaches its class and subject (404) → the question after cleaning (422) → `client_request_id` already used (409) → limits (429, 503 `service_unavailable`) → the question and an empty answer row are stored → the stream. FastAPI's schema 422 (a missing field, more than 4,000 characters) depends on the body only and is answered right after the permission check.

---

## 3. Request and response models

All in `app/schemas/chat.py`. The JSON blocks below are validated against those models by the drift test; they were taken from real responses of the test application.

### 3.1 Conversations

- `ConversationCreateRequest`: `{class_id: uuid, subject_id: uuid | null}`. The pair is fixed for the life of the conversation and can only narrow the caller's scope.
- `ConversationResponse`: `{id, class: {id, name}, subject: {id, name} | null, title: string | null, created_at, last_message_at, message_count}`. `title` is the first 60 characters of the first question (the student's own text), `null` until then. The key is `class` (a JSON key), not `class_`.
- `ConversationListResponse`: `{items: ConversationResponse[], next_cursor: string | null}`. Pass `next_cursor` back unchanged as `cursor`. A cursor the API did not write is `422 invalid_cursor`.

<!-- example: ConversationCreateRequest -->
```json
{
  "class_id": "d64c4fcf-6a6b-4e8d-81ed-a9005d53fb73",
  "subject_id": "a2213644-6662-4db9-8d0a-637096f300eb"
}
```

<!-- example: ConversationResponse -->
```json
{
  "id": "6f84fb23-8299-4628-a686-20fbb42514cd",
  "class": {"id": "d64c4fcf-6a6b-4e8d-81ed-a9005d53fb73", "name": "10-A"},
  "subject": {"id": "a2213644-6662-4db9-8d0a-637096f300eb", "name": "Math"},
  "title": "what is a prop in react",
  "created_at": "2026-11-29T13:16:12.897229Z",
  "last_message_at": "2026-11-29T13:16:14.952791Z",
  "message_count": 2
}
```

<!-- example: ConversationListResponse -->
```json
{
  "items": [
    {
      "id": "6f84fb23-8299-4628-a686-20fbb42514cd",
      "class": {"id": "d64c4fcf-6a6b-4e8d-81ed-a9005d53fb73", "name": "10-A"},
      "subject": {"id": "a2213644-6662-4db9-8d0a-637096f300eb", "name": "Math"},
      "title": "what is a prop in react",
      "created_at": "2026-11-29T13:16:12.897229Z",
      "last_message_at": "2026-11-29T13:16:14.952791Z",
      "message_count": 2
    }
  ],
  "next_cursor": null
}
```

### 3.2 The question

`MessageCreateRequest`: `{content: string, client_request_id: uuid}`.

- `content` is a JSON string of at most 4,000 characters (the schema ceiling). The server cleans it like a search query (Unicode normalised, control, zero-width and direction characters dropped, white space collapsed) and then needs **1 to 500 characters with at least one letter or digit**: otherwise `422 invalid_message` or `422 message_too_long`. Count after cleaning; a client should limit the input box to 500 characters.
- `client_request_id` is chosen by the client **once per question** and reused on a retry (section 7).

<!-- example: MessageCreateRequest -->
```json
{
  "content": "what is a prop in react",
  "client_request_id": "0b6d3f0e-4a47-4e53-9d8f-6c4d7f2d9b11"
}
```

### 3.3 History

`MessageListResponse`: `{items: MessageResponse[], has_more: boolean}`. A page holds `limit` messages, oldest first. For older messages pass the **first** item's id as `before`; `has_more` is `false` on the oldest page.

`MessageResponse`: `{id, role: "user" | "assistant", content, created_at, route, outcome, language, citations, feedback, partial}`.

- A question has `route`, `outcome` and `language` `null`, no citations, no feedback.
- `route` is `schedule`, `clarify` or `rag`; `language` is `en`, `mr`, `hi` or `unknown`.
- `outcome` is one of the values of section 4.5. An answer that is still being written has `outcome: "pending"` and empty `content`. A `pending` answer older than 120 seconds is reported as `interrupted` with `partial: true` (section 9).
- `partial` is `true` when the stored text is only a part of an answer (cancelled or interrupted).
- `feedback` is the caller's own rating of that answer, or `null`.

`CitationResponse`: `{label, document_title, location_kind: "page" | "slide" | "section", page_start, page_end, heading_path, snippet}`. The **same shape for every role** (section 11). `page_start` and `page_end` are `null` for a `section`. After a document was purged `heading_path` and `snippet` read `""` (blank) while the title stays.

<!-- example: MessageListResponse -->
```json
{
  "items": [
    {
      "id": "5cc93532-ca8f-4c09-b44d-8295c54aaebf",
      "role": "user",
      "content": "what is a prop in react",
      "created_at": "2026-11-29T13:16:14.123661Z",
      "route": null,
      "outcome": null,
      "language": null,
      "citations": [],
      "feedback": null,
      "partial": false
    },
    {
      "id": "5112f46e-8efa-4636-a75e-bd5a347d2152",
      "role": "assistant",
      "content": "A prop is an input [S1] and state is local [S2].",
      "created_at": "2026-11-29T13:16:14.171541Z",
      "route": "rag",
      "outcome": "answered",
      "language": "en",
      "citations": [
        {
          "label": "S1",
          "document_title": "Intro to React",
          "location_kind": "page",
          "page_start": 3,
          "page_end": 3,
          "heading_path": "Components > Props",
          "snippet": "A prop is an input that a parent component passes to a child component."
        },
        {
          "label": "S2",
          "document_title": "Intro to React",
          "location_kind": "page",
          "page_start": 4,
          "page_end": 5,
          "heading_path": "Components > State",
          "snippet": "State is data that one component owns and changes over time."
        }
      ],
      "feedback": {"rating": "up", "comment": "Clear and short.", "updated_at": "2026-11-29T13:16:16.453060Z"},
      "partial": false
    }
  ],
  "has_more": false
}
```

### 3.4 Feedback

- `FeedbackRequest`: `{rating: "up" | "down", comment: string | null}`. The comment is cleaned and then 0-500 characters (`422 comment_too_long`; an empty comment is stored as `null`).
- `FeedbackResponse`: `{rating, comment, updated_at}`. The rating belongs to the caller and to one assistant message of the caller; `PUT` again replaces it.

<!-- example: FeedbackRequest -->
```json
{"rating": "up", "comment": "Clear and short."}
```

<!-- example: FeedbackResponse -->
```json
{"rating": "up", "comment": "Clear and short.", "updated_at": "2026-11-29T13:16:16.453060Z"}
```

### 3.5 Tenant chat settings (tenant admin)

`ChatSettingsResponse`: `{chat_enabled, retention_days, allowed_llm_providers, daily_token_budget, effective_daily_token_budget}`.

- `retention_days`: `null` keeps everything (the default); otherwise a whole number from 30 to 3650.
- `allowed_llm_providers`: `null` is the platform's own list; `[]` means no model at all (answers are the retrieval-only fallback); otherwise exact provider names.
- `daily_token_budget`: `null` is the platform default; `effective_daily_token_budget` is the limit applied today.

`ChatSettingsUpdateRequest` (PATCH): any of `chat_enabled`, `retention_days`, `allowed_llm_providers`, `daily_token_budget`; at least one; booleans and whole numbers only (no strings, no `1.0`). Every refusal is a `422` with a stable code (section 5). A body that is not JSON at all gets FastAPI's own 422. There is no bot-name setting.

<!-- example: ChatSettingsResponse -->
```json
{
  "chat_enabled": true,
  "retention_days": null,
  "allowed_llm_providers": null,
  "daily_token_budget": null,
  "effective_daily_token_budget": 300000
}
```

<!-- example: ChatSettingsUpdateRequest -->
```json
{"retention_days": 180}
```

---

## 4. The answer stream (`POST .../messages`)

### 4.1 Transport

Response `200`, `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-store`, `X-Accel-Buffering: no`, `Connection: keep-alive`, plus the usual security headers. No compression. Each event is `event: <name>\ndata: <one-line JSON>\n\n`; the JSON never contains a raw line break (it is escaped), and text is sent as UTF-8. A comment line `: ping` arrives after every 15 seconds of quiet (a heartbeat; ignore it). The server ends a stream after 60 seconds at most.

The route is a `POST`, so a browser `EventSource` cannot be used: read the response body of `fetch` and parse the events yourself. Parse by the `event:` name and `JSON.parse` the `data:` line; ignore comment lines and unknown event names.

### 4.2 Events (order and fields)

The models are `SseMetaEvent`, `SseTokenEvent`, `SseReplaceEvent`, `SseCitationsEvent`, `SseDoneEvent` and `SseErrorEvent` in `app/schemas/chat.py`.

| Event | When | Data |
|---|---|---|
| `meta` | first, always, exactly once | `{message_id, user_message_id, route, language}`. `message_id` is the assistant message (already stored, `pending`); `user_message_id` is the question |
| `token` | 0 or more | `{text}`: the next piece of answer text, already filtered. Append it |
| `replace` | at most once | `{text, outcome}`: **discard everything shown so far and show `text` instead** (a fixed refusal). `outcome` is the final outcome |
| `citations` | at most once, directly before `done`, only when the answer has any | `{items: CitationResponse[]}` |
| `error` | at most once; then the stream ends | `{code, message, partial}` (codes in section 5.2). `message` is a fixed text in the question's language (`en` or `mr`) |
| `done` | last, on success (also after a `replace`) | `{outcome, partial: false, usage: {prompt_tokens, completion_tokens, estimated}, latency_ms: {first_token, total}}` |

Rules a client can rely on:

1. A stream starts with `meta` and ends with **exactly one** of `done` or `error`, never both. If the connection ends with neither, treat the answer as interrupted and reload the message (section 8).
2. `token` events come before `replace`, `citations` and `done`. `citations` is never sent after `error`.
3. The text the client ends up with (all `token` texts, or the `text` of the last `replace`) equals the stored answer `content`, except after an `error` with `partial: true` (the stored text is what was sent).
4. `usage` is the caller's own token count (`estimated: true` when the provider reported none). No provider, model or score is in the stream.
5. A schedule or clarify answer (`route` is `schedule` or `clarify`) is a single `token`, then `done` with `usage` zeros and `estimated: false`; it never has citations.
6. The answer text may contain labels like `[S1]`; the label of a source of this answer is in `citations`. See section 11 for how to link them.

### 4.3 Real streams

These are the wire bytes of three turns of a fake model through the full application (a student asking `what is a prop in react` in class 10-A; ids and latencies differ on every run and are the only parts the test lets differ).

**An answer with citations** (`meta`, several `token`, `citations`, `done`):

<!-- stream: answered -->
```text
event: meta
data: {"message_id":"68d57458-1a36-4854-a971-6e3b805168b9","user_message_id":"f764aa9f-7526-400c-aed6-65e32c0abcd7","route":"rag","language":"en"}

event: token
data: {"text":"A prop is an input"}

event: token
data: {"text":" "}

event: token
data: {"text":"[S1]"}

event: token
data: {"text":" and state is local [S2]."}

event: citations
data: {"items":[{"label":"S1","document_title":"Intro to React","location_kind":"page","page_start":3,"page_end":3,"heading_path":"Components > Props","snippet":"A prop is an input that a parent component passes to a child component."},{"label":"S2","document_title":"Intro to React","location_kind":"page","page_start":4,"page_end":5,"heading_path":"Components > State","snippet":"State is data that one component owns and changes over time."}]}

event: done
data: {"outcome":"answered","partial":false,"usage":{"prompt_tokens":900,"completion_tokens":120,"estimated":false},"latency_ms":{"first_token":1593,"total":1593}}

```

**A `replace`:** the model wrote text without any valid source label, so the server retracts it. The client already **showed** `Props are inputs. Nothing cited.` and must now show the refusal instead:

<!-- stream: replace -->
```text
event: meta
data: {"message_id":"37755106-2389-4856-98d5-cde267aae8ca","user_message_id":"65feee68-9d72-455d-ad4f-f1ac5523b825","route":"rag","language":"en"}

event: token
data: {"text":"Props are inputs."}

event: token
data: {"text":" Nothing cited."}

event: replace
data: {"text":"I couldn't find this in your class material. Try asking in a different way, or ask your teacher.","outcome":"no_valid_citations"}

event: done
data: {"outcome":"no_valid_citations","partial":false,"usage":{"prompt_tokens":900,"completion_tokens":120,"estimated":false},"latency_ms":{"first_token":1438,"total":1438}}

```

**An `error` after some text:** the provider failed in the middle of the answer. The stored answer keeps the text that was sent, marked partial; `done` is not sent:

<!-- stream: error -->
```text
event: meta
data: {"message_id":"7bb6ae23-e687-4847-ba8e-60cdf9e222e3","user_message_id":"b6a13eda-e4a0-450c-9af8-2378318f9933","route":"rag","language":"en"}

event: token
data: {"text":"Props are"}

event: token
data: {"text":" inputs [S1]"}

event: error
data: {"code":"stream_interrupted","message":"The answer was interrupted. Please ask again.","partial":true}

```

### 4.4 The two Marathi texts the client may receive in an `error` event

`message` follows the question's language. Marathi texts (all texts of the stream errors, the refusals, the schedule templates) are on the native-review list of `docs/phase6-plan.md` 4.4 (a pilot gate); the codes never change. Always branch on `code`, never on `message`.

### 4.5 Outcomes

`outcome` of a stored answer and of `done` / `replace`:

| Outcome | Meaning |
|---|---|
| `pending` | still being written (only in history, never in `done`) |
| `answered` | a model answer with at least one valid citation |
| `truncated` | the model hit its length limit; the text is complete up to that point |
| `not_found` | nothing in the class material matched well enough; a fixed text, no model call |
| `refused_by_model` | the model said the material does not answer it; the client gets the fixed refusal (via `replace`) |
| `no_valid_citations` | the model's text had no valid source label; the fixed refusal replaced it |
| `fallback_retrieval_only`, `budget_retrieval_only` | no model answer could be written (all models failed, or the tenant's or platform's daily budget is used up); the text is the best passages with an honest sentence, with citations |
| `schedule_answered`, `schedule_no_timetable`, `clarify` | the timetable routes (no model, no citations) |
| `interrupted` | the answer stopped part-way (provider failure, the 60 s cap) or a pending answer went stale (section 9); `partial: true` |
| `cancelled` | the client left; the stored text is what it had received; `partial: true` |
| `blocked_leak` | reserved; stored, never expected in a stream |
| `error` | the turn failed without an answer (see the `error` event) |

---

## 5. Error codes

### 5.1 Before the stream and on the other routes (HTTP)

Fixed English messages; the drift test compares each message with the code. The "Extra fields" column lists the fields besides `code` and `message`.

| Code | HTTP | Where | Message | Extra fields |
|---|---|---|---|---|
| `permission_denied` | 403 | every route | `Missing required permission: '<permission>'.` | |
| `not_found` | 404 | every route | `Resource not found.` | |
| `missing_token` | 401 | every route | `Authentication required.` | |
| `invalid_token` | 401 | every route | (the text names the reason and can differ; branch on the code) | |
| `file_too_large` | 413 | message, settings | `The request body exceeds the maximum allowed size.` | |
| `invalid_message` | 422 | message | `Please type a question.` | |
| `message_too_long` | 422 | message | `Your question is too long. Please make it shorter.` | |
| `duplicate_request` | 409 | message | `This question was already sent. Reload the conversation to see its answer.` | `message_id`, `outcome` |
| `chat_rate_limit_exceeded` | 429 | message | `You are sending questions too quickly. Please wait a moment and try again.` | `retry_after_seconds` |
| `chat_daily_limit_reached` | 429 | message | `You have reached the limit of questions for today. Please try again later.` | `retry_after_seconds` |
| `chat_stream_in_progress` | 429 | message | `An answer is still being written. Please wait until it is finished.` | `retry_after_seconds` |
| `chat_busy` | 429 | message | `The study assistant is busy right now. Please try again in a moment.` | `retry_after_seconds` |
| `conversation_rate_limit_exceeded` | 429 | create conversation | `You have started too many new chats in the last hour. Please wait and try again.` | `retry_after_seconds` |
| `internal_error` | 500 | message (before the stream) | `Something went wrong. Please try again later.` | |
| `chat_disabled` | 503 | message, create | `The study assistant is switched off for your organisation.` | |
| `service_unavailable` | 503 | message, create | `The study assistant is temporarily unavailable. Please try again in a few minutes.` | |
| `invalid_cursor` | 422 | conversation list, history | `This list link is not valid any more. Reload the list.` | |
| `comment_too_long` | 422 | feedback | `Your comment is too long. Please make it shorter.` | |
| `invalid_setting` | 422 | admin settings | `One of the settings is not valid.` | |
| `provider_not_allowed` | 422 | admin settings | `One of the providers is not allowed.` | |
| `token_budget_invalid` | 422 | admin settings | `The daily token budget must be a positive whole number.` | |
| `token_budget_above_platform_ceiling` | 422 | admin settings | `The daily token budget may not be above the platform ceiling.` | |

`file_too_large` is sent when the body is over **32 KB** (every chat route); it is sent by the middleware before the body is read. `internal_error` is the only code of a `500`.

Real answers (recorded from the test application; the messages are those of the table):

<!-- http-error: duplicate_request -->
```text
HTTP 409
{"detail": {"code": "duplicate_request", "message": "This question was already sent. Reload the conversation to see its answer.", "message_id": "ad9f4ae1-5c3a-4dcf-b9dc-1f41bbd96800", "outcome": "answered"}}
```

<!-- http-error: invalid_message -->
```text
HTTP 422
{"detail": {"code": "invalid_message", "message": "Please type a question."}}
```

<!-- http-error: message_too_long -->
```text
HTTP 422
{"detail": {"code": "message_too_long", "message": "Your question is too long. Please make it shorter."}}
```

<!-- http-error: not_found -->
```text
HTTP 404
{"detail": {"code": "not_found", "message": "Resource not found."}}
```

<!-- http-error: chat_rate_limit_exceeded -->
```text
HTTP 429
{"detail": {"code": "chat_rate_limit_exceeded", "message": "You are sending questions too quickly. Please wait a moment and try again.", "retry_after_seconds": 50}}
```

### 5.2 Inside the stream (the `error` event)

After `meta` the HTTP status is already `200`, so failures arrive as an `error` event. The retrieval failures are **never** a 503 before the stream; they are events.

| Code | `partial` | Meaning | English message |
|---|---|---|---|
| `schedule_unavailable` | `false` | the timetable service failed; nothing was sent to a model | `The timetable cannot be read right now. Please try again in a few minutes.` |
| `answer_unavailable` | `false` | every model failed and the retrieval-only fallback is off, or answers are switched off | `The assistant is not available right now. Please try again later.` |
| `stream_interrupted` | `true` | the provider failed mid-answer, or the 60 s cap was reached; the text sent is kept | `The answer was interrupted. Please ask again.` |
| `internal_error` | `false` | an unexpected failure | `Something went wrong. Please try again later.` |
| `search_unavailable` | `false` | the class material cannot be searched now | `Your class material cannot be searched right now. Please try again later.` |
| `search_busy` | `false` | the search is at capacity | `The study assistant is busy right now. Please try again in a moment.` |
| `search_timeout` | `false` | the search took too long | `Searching your class material took too long. Please try again.` |

(`internal_error` also exists as an HTTP `500` before the stream, with the same message.)

---

## 6. Limits

All limits are per signed-in user unless stated. A refused request gives `429` with a `Retry-After` header (whole seconds) and the same number as `retry_after_seconds` in the body; a refusal uses up nothing, so wait that long and retry. The defaults below are configuration (`CHAT_*` settings) and may differ per deployment: read `Retry-After`, do not hard-code the numbers.

| Limit | Default | Code |
|---|---|---|
| Questions per minute | 6 | `chat_rate_limit_exceeded` |
| Questions per rolling 24 hours | 40 | `chat_daily_limit_reached` |
| Answers streaming at the same moment | 1 per user | `chat_stream_in_progress` |
| Answers streaming at the same moment | 10 per tenant | `chat_busy` |
| New conversations per hour | 20 | `conversation_rate_limit_exceeded` |
| Characters of a question (after cleaning) | 500 (4,000 schema ceiling) | `message_too_long` |
| Characters of a feedback comment (after cleaning) | 500 (4,000 schema ceiling) | `comment_too_long` |
| Body of any chat request | 32 KB | `file_too_large` (413) |
| Length of one stream | 60 s | `stream_interrupted` event |

Questions the router answers from the timetable count against the same per-user limits. When the platform's daily token budget (or the tenant's) is used up, the answer is **not** an error: it is the retrieval-only answer (`budget_retrieval_only`). If the limit store is unreachable the server answers `503 service_unavailable` (it fails closed).

---

## 7. Idempotency: `client_request_id`

Generate one UUID per question and **send the same one again if you retry the same question** (a dropped connection, a double click, a second tab).

- The server stores the id with the question. A second request with the same id in the same conversation answers `409 duplicate_request` **before** any limit is taken and without starting a second answer.
- The 409 body carries `message_id` (the answer to the first request) and its `outcome`. Reload that message (`GET .../messages`) and show it. If `outcome` is `pending` the first request is still streaming: wait and reload. A `pending` answer older than 120 s reads as `interrupted` (section 9).
- A different question needs a new id. The id is scoped to the conversation of the caller; another user's id never gives a 409.

---

## 8. Cancelling (the Stop button)

Abort the `fetch` (an `AbortController`), close the tab or navigate away. The server notices the disconnect, closes the model stream at once, releases the answer slot, and stores what the client had received with `outcome: "cancelled"` and `partial: true`. The question and the partial answer then show in history. There is no cancel route and no cancel event.

If the network drops before `done` or `error`, the client cannot tell whether the answer finished: reload the conversation history. The stored row is the truth.

---

## 9. A `pending` answer older than 120 seconds

The answer row exists from the moment the question is accepted (`outcome: "pending"`, empty text). If the server dies before it can finish the row, a background sweeper marks it `interrupted` later. Until then **every read** (history, the 409 of a duplicate) reports a `pending` row older than `CHAT_PENDING_STALE_SECONDS` (120) as `outcome: "interrupted"`, `partial: true`, exactly as the sweeper will write it. So: `pending` younger than 120 s means "maybe still streaming"; older means "it is not coming". Show an interrupted answer with an "ask again" action (use a **new** `client_request_id`).

---

## 10. Roles and scope

- `chat:use` is held by students, teachers and tenant admins. Anyone else gets `403 permission_denied` on every `/chat` route. `settings:manage` (tenant admin) is needed for the settings routes; a student or teacher gets 403 there.
- A conversation belongs to one user and is bound to one class (and optionally one subject). **Nobody else can read it**: not an admin, not the teacher of the class (the same 404 as for an id that does not exist).
- The **read scope** is a set of (class, subject) pairs: students: the subjects of the classes they are enrolled in; teachers: their assigned (class, subject) pairs; admins: every pair a class offers. Only **published** documents are ever used.
- Creating a conversation and **asking a question** check the caller's *current* read scope for the conversation's class and subject on every request: if the student was removed from the class, the question is `404 not_found`. **Reading the history** checks it too (`404` when the class or subject is no longer in scope). Listing, getting, deleting a conversation and **rating an own answer** do not re-check the scope (a student can always see the list, delete their own conversation and rate their own answers).
- A question searches only the pair(s) of its conversation, never the caller's whole scope.

---

## 11. What the frontend must NOT assume

1. **Students never get document ids, file names, scores or flag marks.** A citation carries exactly `label`, `document_title`, `location_kind`, `page_start`, `page_end`, `heading_path` and `snippet`, for every role (teachers and admins too, in this version). There is no download link, no document route and no similarity number for chat. Do not build a "open the file" link from a citation.
2. **`provider` and `model_key` are staff-only**, and are not in any stream, history or settings response of this API. Do not display, expect or log a model name on the client. `usage` in `done` is only a token count.
3. **Never parse a citation `snippet` for `[S#]` labels.** A snippet is raw source text: it may contain anything, including `[S3]` (a document can say that). The label of a citation is the `label` field. To link the labels in the answer text, take them from the **answer text** only and match them against the `label` values of `citations`; a label in the answer with no matching citation stays plain text.
4. **A `replace` event can arrive, and the client must show its text.** Tokens may already be on screen; on `replace` throw them away and show `replace.text` (it is the final text; the stored answer equals it). Do not append it and do not ignore it. Handle it also when no `token` came before.
5. **A history route can answer 404 for a conversation the caller used yesterday**: the conversation's class or subject can leave the caller's scope (for example a student moved to another class). Treat it like any not-found: remove the conversation from the screen; do not retry.
6. **The `message` of an error is for display, the `code` is for logic.** Never branch on message text, which is fixed English (or Marathi in a stream error) and may change wording.
7. **Do not assume the stream ends with `done`.** It may end with `error` (possibly after text), with a dropped connection, or after a cancel. The history is the source of truth.
8. **Do not assume an answer has citations**, nor that every `[S#]` in the text has one (an invented label is removed by the server, but a fixed refusal or a schedule answer has none), nor that `done.outcome` is `answered`: read section 4.5.
9. **Do not assume one token event is one word** (an event can hold part of a word, a label split in pieces is rejoined by the server before sending, whitespace alone can be an event).
10. **Do not render model, snippet, title, heading or comment text as HTML.** Plain text only.
11. **Do not assume the limits' numbers**: read `Retry-After`.
12. **Do not use `EventSource`**; the request is a `POST` with a bearer token.

---

## 12. Where the code is

| Part | File |
|---|---|
| Routes | `app/api/v1/chat.py`, `app/api/v1/admin_chat.py` |
| Models | `app/schemas/chat.py` |
| The turn and the SSE writer | `app/services/chat_messages.py`, `app/services/chat_sse.py`, `app/services/rag_answer.py` |
| Error texts | `app/services/chat_messages.py`, `app/services/chat_conversations.py`, `app/services/chat_feedback.py`, `app/services/chat_settings.py` |
| Contract tests | `tests/test_chat_api_docs.py`, `tests/test_chat_stream_contract.py` |
