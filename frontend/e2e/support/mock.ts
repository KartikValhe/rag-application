import type { APIRequestContext } from "@playwright/test";
import type { Plan } from "../mock-api/streams.ts";
import { MOCK_PORT } from "./env.ts";

export interface LogEntry {
  n: number;
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  user: string | null;
  status: number;
}

export const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;

/** The test's handle on the mock API (the control routes under /__mock). These calls go from the test runner, not from the browser. */
export class Mock {
  private readonly request: APIRequestContext;
  constructor(request: APIRequestContext) {
    this.request = request;
  }
  async reset(): Promise<void> {
    await this.request.post(`${MOCK_URL}/__mock/reset`);
  }
  /** The next question (one plan per question, in order) is answered as the plan says. */
  async plan(...plans: Plan[]): Promise<void> {
    await this.request.post(`${MOCK_URL}/__mock/plan`, { data: plans });
  }
  /** Every question that has no queued plan uses this one. */
  async defaultPlan(plan: Plan): Promise<void> {
    await this.request.post(`${MOCK_URL}/__mock/default-plan`, { data: plan });
  }
  async log(): Promise<LogEntry[]> {
    return (await (await this.request.get(`${MOCK_URL}/__mock/log`)).json()) as LogEntry[];
  }
  async unmocked(): Promise<string[]> {
    return (await (await this.request.get(`${MOCK_URL}/__mock/unmocked`)).json()) as string[];
  }
  /** Requests the app made, filtered by method and a path pattern (the path has no /api/v1 prefix). */
  async calls(method: string, pattern: RegExp): Promise<LogEntry[]> {
    return (await this.log()).filter((e) => e.method === method && pattern.test(e.path));
  }
}
