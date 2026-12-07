# Real stream fixtures (step 6b-3c)

Raw wire text of real chat answers from the working backend, recorded with `scripts/stream_probe.ts --save`, then scrubbed by `scripts/scrub_sse_fixture.ts` (ids, e-mails, tokens, file names and tenant slugs replaced; everything else as recorded). Never edit one by hand, never commit a raw recording. How to record a new one: `docs/dev-e2e-chat.md`, section 18.

| Fixture | Outcome or error code | Language | Recorded | Source |
|---|---|---|---|---|
| `answered_en.sse` | answered | en | 2026-12-06 | demo data |
| `answered_mr.sse` | answered | mr | 2026-12-07 | demo data |
| `refused_by_model_en.sse` | refused_by_model (a `replace` event, no tokens before it) | en | 2026-12-07 | demo data |
| `not_found_mr.sse` | not_found | mr | 2026-12-06 | demo data |
| `not_found_en.sse` | not_found | en | 2026-11-30 | demo data |
| `schedule_answered.sse` | schedule_answered | en | 2026-11-30 | demo data |
| `fallback_retrieval_only_mr.sse` | fallback_retrieval_only | mr | 2026-11-30 | demo data |
| `error_answer_unavailable.sse` | error event, code answer_unavailable | en | 2026-11-30 | demo data |
| `error_internal.sse` | error event, code internal_error | en | 2026-12-07 | demo data |

No real recording exists yet for `truncated` or `no_valid_citations`: those two outcomes are still tested with synthetic streams (`__tests__/chatStreams.ts`).
