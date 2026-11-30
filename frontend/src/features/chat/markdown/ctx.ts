// Shared state of one parse: the step counter (every character the parser examines counts one step, so a test can
// prove linear time without a clock), the node counter and the limits.

export interface ParseLimits {
  /** Characters parsed; the rest becomes one plain-text tail. */
  maxInput: number;
  /** Nodes in the whole tree; over it, the rest of the answer becomes plain text. */
  maxNodes: number;
}

export interface Ctx {
  steps: number;
  nodes: number;
  /** Node budget of the structured part (the limit minus the room kept for a plain-text tail). */
  budget: number;
  /** Set when the structured part went over its budget. The caller then falls back to plain text. */
  over: boolean;
  /** Line index of the top-level block being parsed (used to find where the plain-text tail starts). */
  topStart: number;
}

export function newCtx(budget: number): Ctx {
  return { steps: 0, nodes: 0, budget, over: false, topStart: 0 };
}

/** Count nodes made; flag the overflow as soon as the budget is passed so loops can stop early. */
export function addNodes(ctx: Ctx, n: number): void {
  ctx.nodes += n;
  if (ctx.nodes > ctx.budget) ctx.over = true;
}
