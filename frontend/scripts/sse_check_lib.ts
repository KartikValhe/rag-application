// Library of the SSE proxy check (scripts/sse_check.ts). It asks ONE chat question through a base URL and reports, from
// timestamps of the arriving events, whether the answer streams or arrives in one lump (a proxy that buffers).
//
// Every safety rule is the stream probe's own and is REUSED, not copied (stream_probe_lib.ts): the URL rules (no credentials,
// path, query or fragment; redirect "manual" on every call), the refusal of proxy variables, the credentials from the
// environment only (the password has no option), the scrubbing printer and the login flow itself (runProbe).
// This file adds only: the timing classifier, the rules for a target that is not on this machine, and the report.
//
// A target that is not on this machine is allowed only when ALL hold (each has a test in scripts/__tests__/sse_check.test.ts):
//   --allow-host <exact host[:port]> equals the host of the URL, the URL is https, no proxy variable is set, the password is
//   in the environment (it is sent only to that host, in the login body), the run is interactive, and the owner types the
//   host name back after one line that names it. Nothing is sent before that.
import { createSseParser } from "../src/features/chat/sse/parseSse.ts";
import { DEFAULT_BASE_URL, checkBaseUrl, makePrinter, proxyVariablesSet, readCredentials, runProbe, type ProbeRunOptions } from "./stream_probe_lib.ts";
import { parseArgs } from "node:util";

/** The only options. A test pins this list: nothing here takes a secret. */
export const CHECK_OPTION_NAMES = ["base-url", "allow-host", "class", "subject", "show-text"] as const;

export const VERDICT_STREAMING = "streaming OK";
export const VERDICT_BUFFERED = "BUFFERED (all events arrived together at the end)";
export const VERDICT_INCONCLUSIVE = "inconclusive";
export type Verdict = typeof VERDICT_STREAMING | typeof VERDICT_BUFFERED | typeof VERDICT_INCONCLUSIVE;

/**
 * Thresholds of the verdict, in milliseconds after the request was sent. Only `token` events count.
 *  - minTokenEvents: fewer token events say nothing (a schedule answer is one piece).
 *  - lumpWindowMs:   tokens that all arrived within this window of each other form one lump.
 *  - lateMs:         a lump that starts at or after this time is "at the end"; an earlier one may be a very fast answer.
 *  - minSpreadMs:    tokens spread over at least this long are a stream (if no single pause holds most of it).
 *  - maxGapShare:    the longest pause between two tokens may be at most this share of that spread.
 */
export const THRESHOLDS = { minTokenEvents: 5, lumpWindowMs: 300, lateMs: 1000, minSpreadMs: 500, maxGapShare: 0.8 } as const;

export interface TimedEvent {
  name: string;
  /** Milliseconds after the request was sent, at the moment the bytes holding this event arrived. */
  at: number;
}

export interface TimingReport {
  timeToFirstEvent: number | null;
  timeToFirstToken: number | null;
  tokenCount: number;
  longestGap: number | null;
  total: number | null;
  verdict: Verdict;
  /** A fixed sentence that explains the verdict. */
  reason: string;
}

// ── the classifier ───────────────────────────────────────────────────────────────────────────────────

export function classifyTiming(events: readonly TimedEvent[], total: number | null): TimingReport {
  const all = events.filter((e) => Number.isFinite(e.at)).sort((a, b) => a.at - b.at);
  const tokens = all.filter((e) => e.name === "token");
  let longestGap: number | null = null;
  for (let i = 1; i < all.length; i += 1) longestGap = Math.max(longestGap ?? 0, all[i].at - all[i - 1].at);
  const base = {
    timeToFirstEvent: all.length > 0 ? all[0].at : null,
    timeToFirstToken: tokens.length > 0 ? tokens[0].at : null,
    tokenCount: tokens.length,
    longestGap,
    total: typeof total === "number" && Number.isFinite(total) ? total : null,
  };
  const done = (verdict: Verdict, reason: string): TimingReport => ({ ...base, verdict, reason });

  if (tokens.length < THRESHOLDS.minTokenEvents) {
    return done(VERDICT_INCONCLUSIVE, `fewer than ${THRESHOLDS.minTokenEvents} token events arrived: ask a question with a longer answer.`);
  }
  const first = tokens[0].at;
  const spread = tokens[tokens.length - 1].at - first;
  let longestTokenGap = 0;
  for (let i = 1; i < tokens.length; i += 1) longestTokenGap = Math.max(longestTokenGap, tokens[i].at - tokens[i - 1].at);

  if (spread <= THRESHOLDS.lumpWindowMs) {
    if (first >= THRESHOLDS.lateMs) return done(VERDICT_BUFFERED, `every token event arrived within ${THRESHOLDS.lumpWindowMs} ms of the others, ${THRESHOLDS.lateMs} ms or more after the request.`);
    return done(VERDICT_INCONCLUSIVE, "every token event arrived together but early: a very fast answer looks the same as a buffered one. Ask a longer question.");
  }
  if (spread >= THRESHOLDS.minSpreadMs) {
    if (longestTokenGap <= spread * THRESHOLDS.maxGapShare) return done(VERDICT_STREAMING, "token events arrived spread over time, without one pause that holds most of it.");
    return done(VERDICT_INCONCLUSIVE, "token events arrived in two or more lumps with a long pause between them.");
  }
  return done(VERDICT_INCONCLUSIVE, "the token events are spread over too short a time to tell a stream from a lump.");
}

// ── arguments ────────────────────────────────────────────────────────────────────────────────────────

export interface CheckArgs {
  /** As typed. It is validated by the probe's own URL rules in runCheck. */
  baseUrl: string;
  allowHost: string | null;
  classFilter: string | null;
  subjectFilter: string | null;
  showText: boolean;
  question: string;
}

type Refusal = { ok: false; reason: string };
const ALLOW_HOST_RE = /^[a-z0-9][a-z0-9.-]{0,252}(?::\d{1,5})?$/;

export function parseCheckArgs(argv: string[]): { ok: true; args: CheckArgs } | Refusal {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        "base-url": { type: "string" },
        "allow-host": { type: "string" },
        class: { type: "string" },
        subject: { type: "string" },
        "show-text": { type: "boolean" },
      },
    });
  } catch {
    // The text of the parser error repeats the offending argument, which could be a secret: it is not used.
    return { ok: false, reason: `unknown or malformed option. Allowed: ${CHECK_OPTION_NAMES.map((n) => `--${n}`).join(", ")}.` };
  }
  const question = parsed.positionals.length === 1 ? parsed.positionals[0].trim() : "";
  if (parsed.positionals.length !== 1 || question === "") return { ok: false, reason: "give exactly one question, in quotes." };
  const allowHost = parsed.values["allow-host"] ?? null;
  if (allowHost !== null && !ALLOW_HOST_RE.test(allowHost)) {
    return { ok: false, reason: "--allow-host must be one exact host name in lower case (letters, digits, hyphens, dots), with a port only if the URL has one." };
  }
  return {
    ok: true,
    args: {
      baseUrl: parsed.values["base-url"] ?? DEFAULT_BASE_URL,
      allowHost,
      classFilter: parsed.values.class ?? null,
      subjectFilter: parsed.values.subject ?? null,
      showText: parsed.values["show-text"] === true,
      question,
    },
  };
}

// ── timing tap ───────────────────────────────────────────────────────────────────────────────────────

/** Wraps fetch: for an event-stream answer it notes when each event arrived (and nothing of its text), and passes the bytes on unchanged. */
function tapEventStream(inner: typeof fetch, now: () => number) {
  const events: TimedEvent[] = [];
  // `last` is the arrival of the newest bytes: the client stops reading at the `done` event, so the end of the body may never be seen.
  const state: { sawStream: boolean; total: number | null; last: number | null } = { sawStream: false, total: null, last: null };
  const wrapped = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const sentAt = now();
    const response = await inner(url as string, init);
    const type = response.headers.get("content-type") ?? "";
    if (response.status !== 200 || !/^\s*text\/event-stream/i.test(type) || !response.body) return response;
    state.sawStream = true;
    const parser = createSseParser();
    const tap = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const at = Math.round(now() - sentAt);
        state.last = at;
        for (const item of parser.push(chunk)) if (item.kind === "event") events.push({ name: item.name, at });
        controller.enqueue(chunk);
      },
      flush() {
        state.total = Math.round(now() - sentAt);
      },
    });
    return new Response(response.body.pipeThrough(tap), { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  return { fetch: wrapped as unknown as typeof fetch, events, state };
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────

export interface CheckRunOptions extends ProbeRunOptions {
  /** True only when stdin and stdout are a terminal. A target that is not on this machine is refused otherwise. */
  interactive: boolean;
  /** Shows the prompt and returns the line the owner typed (null at end of input). */
  confirm: (prompt: string) => Promise<string | null>;
}

export const EXIT_OK = 0;
export const EXIT_RUN_FAILED = 1;
export const EXIT_REFUSED = 2;
export const EXIT_BUFFERED = 3;
export const EXIT_INCONCLUSIVE = 4;

export async function runCheck(o: CheckRunOptions): Promise<number> {
  const refuse = (reason: string): number => {
    o.err(`sse_check refuses: ${reason}`); // every reason is a fixed text or a list of variable names
    return EXIT_REFUSED;
  };

  const parsed = parseCheckArgs(o.argv);
  if (!parsed.ok) return refuse(parsed.reason);
  const args = parsed.args;

  // 1. The target: this machine, or exactly the host the owner named (https only).
  let remoteHost: string | undefined;
  const local = checkBaseUrl(args.baseUrl);
  if (!local.ok) {
    if (args.allowHost === null) return refuse(`${local.reason} A host elsewhere also needs --allow-host <exact host>, https and your confirmation.`);
    const remote = checkBaseUrl(args.baseUrl, args.allowHost);
    if (!remote.ok) return refuse(remote.reason);
    remoteHost = args.allowHost;
  }

  // 2. The same refusals as the probe, here BEFORE the confirmation, so the owner is not asked and then refused.
  const proxies = proxyVariablesSet(o.env);
  if (proxies.length > 0) return refuse(`unset ${proxies.join(", ")}: a password must not go through a proxy.`);
  const credentials = readCredentials(o.env);
  if (!credentials.ok) return refuse(`set ${credentials.missing.join(", ")}.`);
  const secrets: string[] = [credentials.creds.password];
  const say = makePrinter(o.out, secrets);
  const sayErr = makePrinter(o.err, secrets);

  // 3. A remote host: one line that names it, then the owner types it back. Nothing has been sent yet.
  if (remoteHost !== undefined) {
    if (!o.interactive) return refuse("a host that is not on this machine needs an interactive terminal, so that you can confirm it. Nothing was sent.");
    say(`This run will send the login, including the password from your environment, and one chat question to ${remoteHost} over https.`);
    const typed = await o.confirm(`Type the host name (${remoteHost}) to continue, anything else stops: `);
    if (typed !== remoteHost) return refuse("the host name was not confirmed. Nothing was sent.");
  }

  // 4. The probe does the login, the conversation and the stream; this file only watches the clock on the event stream.
  const tap = tapEventStream(o.fetch, o.now);
  const probeArgv = [
    "--base-url",
    args.baseUrl,
    ...(args.classFilter !== null ? ["--class", args.classFilter] : []),
    ...(args.subjectFilter !== null ? ["--subject", args.subjectFilter] : []),
    ...(args.showText ? ["--show-text"] : []),
    "--",
    args.question,
  ];
  const probeCode = await runProbe({ ...o, argv: probeArgv, fetch: tap.fetch, remoteHost });
  if (probeCode === EXIT_REFUSED) return probeCode;

  // 5. The report: numbers and a verdict, never the text of the question or of the answer.
  if (!tap.state.sawStream) {
    sayErr("No event stream was received, so there is nothing to judge (see the lines above).");
    return EXIT_RUN_FAILED;
  }
  const report = classifyTiming(tap.events, tap.state.total ?? tap.state.last);
  const ms = (value: number | null) => (value === null ? "none" : `${value} ms`);
  say("Timing of the event stream (from the moment the question was sent):");
  say(`  time to first event: ${ms(report.timeToFirstEvent)}`);
  say(`  time to first token: ${ms(report.timeToFirstToken)}`);
  say(`  token events: ${report.tokenCount}`);
  say(`  longest gap: ${ms(report.longestGap)}`);
  say(`  total time: ${ms(report.total)}`);
  say(`verdict: ${report.verdict}`);
  say(`  why: ${report.reason}`);
  if (report.verdict === VERDICT_BUFFERED) return EXIT_BUFFERED;
  if (report.verdict === VERDICT_INCONCLUSIVE) return EXIT_INCONCLUSIVE;
  return probeCode === 0 ? EXIT_OK : EXIT_RUN_FAILED;
}
