import React, { useEffect, useMemo, useRef, useState } from "react";
import { MemoryRouter, useInRouterContext } from "react-router-dom";
import { ROUTER_FUTURE } from "@/routerFuture";
import { Trash2 } from "lucide-react";
import { cn } from "@/utils/cn";
import type { ChatRestApi } from "../api/chatApi";
import type { Citation } from "../api/chatSchemas";
import type { ChatTurnView } from "../controller/types";
import type { Timers } from "../controller/time";
import type { WaitView } from "../controller/waitCountdown";
import { mapChatErrorCode } from "../errors/chatErrors";
import { useChatLabels } from "../i18n/useChatLabels";
import { ChatTopBar } from "../page/ChatTopBar";
import { Composer } from "../page/Composer";
import { MessageList } from "../page/MessageList";
import { CountdownLine, InlineAction, TurnProblem } from "../page/OutcomeNotice";
import { ScopePicker, type ScopeChange } from "../page/ScopePicker";
import type { ScopeClass } from "../page/scopeData";
import { THINKING_SLOW_MS } from "../page/thinkingRules";
import { initialTurnState } from "../turn/reducer";
import type { TurnState } from "../turn/types";

// DEVELOPMENT-ONLY section of the render lab: the new chat layout (step 6b-13) on a FAKE controller. No backend, no storage, no logging.
// It draws the real parts of the page (top bar, message list, question box) inside a frame whose width can be set to a phone's, so the
// layout can be reviewed on a phone and on a desktop. Scenarios: the empty chat with the pickers, thinking, slow thinking (the 8-second
// line), streaming, a finished answer with sources and the thumbs, a refusal with Ask again, an error with a countdown, a long
// conversation, and a hostile title and message. Pressing Send in the question box runs a short fake turn.
const LAYOUT_LAB_MARKER = "LAYOUT_LAB_MARKER";

const ts = (over: Partial<TurnState>): TurnState => ({ ...initialTurnState, ...over });
const ch = (code: number): string => String.fromCharCode(code);

const CLASSES: ScopeClass[] = [
  { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Class 10A", subjects: [{ id: "11111111-1111-4111-8111-111111111111", name: "Mathematics" }, { id: "22222222-2222-4222-8222-222222222222", name: "Physics" }] },
  { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Class 9B", subjects: [{ id: "33333333-3333-4333-8333-333333333333", name: "Art" }] },
];

const CITATIONS: Citation[] = [
  { label: "S1", document_title: "Science notes, chapter 1", location_kind: "page", page_start: 2, page_end: 2, heading_path: "Chapter 1 > Forces", snippet: "A force is a push or a pull." },
  { label: "S2", document_title: "Science notes, chapter 2", location_kind: "page", page_start: 4, page_end: 5, heading_path: null, snippet: "A force can change the speed or the direction of a moving body." },
] as Citation[];

const HOSTILE = `<img src=x onerror="alert(1)"> <script>alert(2)</script> **bold** [t](javascript:alert(3)) ![p](https://evil.example/p.png) $$x^2$$ ${ch(0x202e)}rtl${ch(0)}end`;
const LONG_WORD = "a-very-long-word-without-spaces-".repeat(8);

const FAKE_WAIT: WaitView = { phase: "counting", display: { kind: "seconds", n: 12 }, startDisplay: { kind: "seconds", n: 12 } };

// A fake rating call: the lab never sends anything anywhere.
const FAKE_API: Pick<ChatRestApi, "putFeedback"> = {
  putFeedback: (_id, input) => Promise.resolve({ rating: input.rating, comment: input.comment ?? null, updated_at: "2026-12-01T10:00:00Z" }),
};

// For the "slow" scenario: the 8-second wait is cut to nothing, so the quiet line is on screen at once.
const NO_WAIT_TIMERS: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms >= THINKING_SLOW_MS ? 0 : ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const answered = (id: string, question: string, text: string, over: Partial<TurnState> = {}): ChatTurnView => ({
  id,
  question,
  turn: ts({ phase: "done", text, language: "en", outcome: "answered", messageId: `lab-m-${id}`, userMessageId: `lab-u-${id}`, ...over }),
});

type Tail = "none" | "refusal" | "error";
interface Scenario {
  id: string;
  label: string;
  title: string | null;
  scope: { classTitle: string; subjectName: string | null } | null;
  turns: ChatTurnView[];
  /** The question box shows Stop (a turn is running). */
  running: boolean;
  empty?: boolean;
  menu?: boolean;
  tail?: Tail;
  noWait?: boolean;
}

function buildScenarios(): Scenario[] {
  const scope = { classTitle: "Class 10A", subjectName: "Mathematics" };
  const long: ChatTurnView[] = Array.from({ length: 18 }, (_, i) =>
    answered(`long-${i}`, `Question number ${i + 1}: what is the rule for step ${i + 1}?`, `Answer number ${i + 1}. The rule is to keep both sides of the equation equal.\n\n- first, write the step\n- then, check it`),
  );
  return [
    { id: "empty", label: "empty (heading and the two selects)", title: null, scope: null, turns: [], running: false, empty: true },
    { id: "thinking", label: "thinking (three dots from Send)", title: "Forces and motion", scope, turns: [{ id: "t1", question: "What is a force?", turn: ts({ phase: "connecting" }) }], running: true, menu: true },
    { id: "slow", label: "slow thinking (the 8-second line)", title: "Forces and motion", scope, turns: [{ id: "t1", question: "Explain Newton's three laws.", turn: ts({ phase: "streaming", messageId: "lab-m-slow" }) }], running: true, menu: true, noWait: true },
    { id: "streaming", label: "streaming (Stop in the place of Send)", title: "Forces and motion", scope, turns: [{ id: "t1", question: "What is a force?", turn: ts({ phase: "streaming", text: "A force is a push or a pull. It can change the speed", language: "en" }) }], running: true, menu: true },
    {
      id: "finished",
      label: "finished (sources and the thumbs)",
      title: "Forces and motion",
      scope,
      turns: [answered("f1", "What is a force?", "A force is a push or a pull [S1]. It can change the speed or the direction of a moving body [S2].", { citations: CITATIONS })],
      running: false,
      menu: true,
    },
    {
      id: "refusal",
      label: "refusal (Ask again)",
      title: "Forces and motion",
      scope,
      turns: [{ id: "r1", question: "Who won the match yesterday?", turn: ts({ phase: "done", text: "I could not find this in your class material. Try asking in a different way, or ask your teacher.", language: "en", outcome: "refused_by_model", messageId: "lab-m-r1" }), notice: "refused" }],
      running: false,
      menu: true,
      tail: "refusal",
    },
    {
      id: "error",
      label: "error (with a countdown)",
      title: "Forces and motion",
      scope,
      turns: [{ id: "e1", question: "What is a force?", turn: ts({ phase: "error", text: "", errorCode: "chat_rate_limit_exceeded" }) }],
      running: false,
      menu: true,
      tail: "error",
    },
    { id: "long", label: "long (a long conversation)", title: "Solving equations, step by step", scope, turns: long, running: false, menu: true },
    {
      id: "hostile",
      label: "hostile (title and message)",
      title: HOSTILE,
      scope: { classTitle: LONG_WORD, subjectName: HOSTILE },
      turns: [answered("h1", HOSTILE, `<img src=x onerror="alert(1)"> ok ${LONG_WORD}\n\n<script>alert(1)</script> and [a](javascript:alert(1)) and \\(<img src=x onerror=alert(1)>\\)`)],
      running: false,
      menu: true,
    },
  ];
}

const BUTTON = "min-h-[44px] rounded-md border px-3 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";
const WORDS = "A force is a push or a pull that can change how fast something moves.".split(" ");

const LayoutLab: React.FC<{ timers?: Timers }> = ({ timers }) => {
  const { t } = useChatLabels();
  const scenarios = useMemo(buildScenarios, []);
  const [id, setId] = useState("empty");
  const [phone, setPhone] = useState(false);
  const scenario = scenarios.find((s) => s.id === id) ?? scenarios[0];

  // The picks of the empty scenario, and the questions typed in the lab (each runs a short fake turn).
  const [pick, setPick] = useState<ScopeChange>({ classId: null, subjectId: null });
  const [sent, setSent] = useState<ChatTurnView[]>([]);
  const handles = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const counter = useRef(0);
  const clear = () => {
    for (const handle of handles.current) clearTimeout(handle);
    handles.current = [];
  };
  useEffect(() => {
    setSent([]);
    setPick({ classId: null, subjectId: null });
    return clear;
  }, [id]);
  useEffect(() => clear, []);

  const chosenClass = CLASSES.find((c) => c.id === pick.classId) ?? null;
  const chosenSubject = chosenClass?.subjects.find((s) => s.id === pick.subjectId) ?? null;

  const setTurn = (turnId: string, question: string, turn: TurnState) =>
    setSent((all) => (all.some((x) => x.id === turnId) ? all.map((x) => (x.id === turnId ? { ...x, turn } : x)) : [...all, { id: turnId, question, turn }]));

  // A fake turn: the dots at once, the first word after 1.5 s, then a word every 120 ms, then done. Nothing is sent anywhere.
  const fakeSend = (question: string) => {
    counter.current += 1;
    const turnId = `lab-sent-${counter.current}`;
    setTurn(turnId, question, ts({ phase: "connecting" }));
    handles.current.push(
      setTimeout(() => {
        WORDS.forEach((_, index) => {
          handles.current.push(
            setTimeout(() => {
              const last = index === WORDS.length - 1;
              setTurn(
                turnId,
                question,
                ts({ phase: last ? "done" : "streaming", text: WORDS.slice(0, index + 1).join(" "), language: "en", outcome: last ? "answered" : null, messageId: last ? `lab-m-${turnId}` : null }),
              );
            }, index * 120),
          );
        });
      }, 1500),
    );
  };

  const turns = [...scenario.turns, ...sent];
  const runningSent = sent.some((x) => x.turn.phase === "connecting" || x.turn.phase === "streaming");
  const running = scenario.running || runningSent;
  const scopeKnown = scenario.empty ? (turns.length > 0 && chosenClass ? { classTitle: chosenClass.name, subjectName: chosenSubject?.name ?? null } : null) : scenario.scope;

  const tail =
    scenario.tail === "refusal" ? (
      <div className="flex flex-wrap items-center gap-x-1">
        <InlineAction>{t("error.askAgain")}</InlineAction>
      </div>
    ) : scenario.tail === "error" ? (
      <>
        <TurnProblem info={mapChatErrorCode("chat_rate_limit_exceeded")} turnLanguage="en" />
        <CountdownLine wait={FAKE_WAIT} />
        <div className="flex flex-wrap items-center gap-x-1">
          <InlineAction disabled>{t("error.retry")}</InlineAction>
        </div>
      </>
    ) : null;

  const emptyState = (
    <div className="flex w-full max-w-md flex-col items-center gap-6 text-center">
      <h2 className="text-xl font-semibold text-text">{t("state.empty")}</h2>
      <div className="w-full text-left">
        <ScopePicker classes={CLASSES} classId={chosenClass?.id ?? null} subjectId={chosenSubject?.id ?? null} locked={false} onChange={setPick} />
      </div>
    </div>
  );

  const inRouter = useInRouterContext();
  const content = (
    <section data-marker={LAYOUT_LAB_MARKER} className="mb-8 rounded-lg border border-border bg-surface-card p-4">
      <h2 className="mb-1 text-lg font-semibold text-text">Chat layout</h2>
      <p className="mb-3 text-sm text-text-muted">
        The real top bar, message list and question box on a fake controller. Nothing is sent anywhere. Press Send for a short fake turn (the dots, then the words). Check on a phone and on a desktop: one centred column, the
        three dots, Stop in the place of Send, the thumbs under the answer and Ask again in the notice row never over each other, the menu from the three dots in the top bar.
      </p>
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Scenario">
        {scenarios.map((s) => (
          <button key={s.id} type="button" aria-pressed={s.id === id} className={cn(BUTTON, s.id === id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface text-text hover:bg-surface-hover")} onClick={() => setId(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Frame width">
        <button type="button" aria-pressed={phone} className={cn(BUTTON, phone ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface text-text")} onClick={() => setPhone(true)}>
          Phone width (360 px)
        </button>
        <button type="button" aria-pressed={!phone} className={cn(BUTTON, !phone ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface text-text")} onClick={() => setPhone(false)}>
          Full width
        </button>
      </div>
      <div className={cn("mx-auto w-full", phone && "max-w-[22.5rem]")}>
        <div data-testid="layout-lab-frame" data-scenario={scenario.id} className="flex h-[36rem] max-h-[80dvh] min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-background">
          <h1 className="sr-only">Chat layout lab</h1>
          <ChatTopBar
            preview={false}
            openTitle={scenario.title}
            scope={scopeKnown}
            historyOpen={false}
            onToggleHistory={() => undefined}
            newChatPath="/chat"
            onNewChat={(event) => event.preventDefault()}
            menuItems={scenario.menu ? [{ id: "delete", label: t("delete.action"), icon: <Trash2 className="h-4 w-4" aria-hidden="true" />, onSelect: () => undefined }] : []}
          />
          <MessageList
            key={`list-${scenario.id}`}
            turns={turns}
            busy={running}
            feedbackApi={FAKE_API}
            tail={tail}
            empty={scenario.empty ? emptyState : undefined}
            thinkingTimers={scenario.noWait ? NO_WAIT_TIMERS : timers}
          />
          <Composer key={`composer-${scenario.id}`} busy={running} sendEnabled={!scenario.empty || chosenSubject !== null} onSend={fakeSend} onStop={() => undefined} touchInput={false} />
        </div>
      </div>
    </section>
  );
  return inRouter ? content : <MemoryRouter future={ROUTER_FUTURE}>{content}</MemoryRouter>;
};

export default LayoutLab;
