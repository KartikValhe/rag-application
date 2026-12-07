import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { isFailure, isOffsite, type SeenMessage } from "./guardRules.ts";
import { Mock } from "./mock.ts";

// The test object of the mock suite. Every test gets:
//  - `mock`: a reset mock API, and a check at the end that the app never asked it for a route it does not have (a 501);
//  - an automatic guard that fails the test on any console error or warning, any uncaught page error, and any request to a host that
//    is not this machine (such a request is also blocked, so nothing leaves the computer).
// The rules are in guardRules.ts (checked by e2e/__tests__/guard_rules.test.ts).
// A browser prints "Failed to load resource ... status of 429" as a console error when the server answers an error status on purpose.
// A test that provokes such an answer says so with `guard.allowStatus(429)`; the boot probe of the app (POST /auth/refresh before
// anyone is signed in, answered 401 by design) is always allowed. Nothing else is.

export interface Guard {
  /** This test provokes an HTTP error status on purpose; its console line is not a failure. */
  allowStatus: (...statuses: number[]) => void;
  /** Messages seen so far (errors and warnings only). */
  messages: () => readonly SeenMessage[];
}

export const test = base.extend<{ mock: Mock; guard: Guard }>({
  mock: async ({ request }, use) => {
    const mock = new Mock(request);
    await mock.reset();
    await use(mock);
    // The end of every test: nothing the app asked for was missing from the mock.
    expect(await mock.unmocked(), "the app called a route the mock does not have (501)").toEqual([]);
  },
  guard: [
    async ({ page, context, mock }, use) => {
      void mock;
      const seen: SeenMessage[] = [];
      const pageErrors: string[] = [];
      const offsite: string[] = [];
      const allowed = new Set<number>();
      page.on("console", (msg) => {
        if (msg.type() === "error" || msg.type() === "warning") seen.push({ type: msg.type(), text: msg.text(), url: msg.location().url });
      });
      page.on("pageerror", (err) => pageErrors.push(err.message));
      await context.route(
        (url) => isOffsite(url.toString()),
        async (route) => {
          offsite.push(route.request().url());
          await route.abort();
        },
      );
      await use({ allowStatus: (...s) => s.forEach((n) => allowed.add(n)), messages: () => seen });
      expect(offsite, "a request to a host that is not this machine").toEqual([]);
      expect(pageErrors, "an uncaught error in the page").toEqual([]);
      expect(seen.filter((m) => isFailure(m, allowed)).map((m) => `${m.type}: ${m.text}`), "console errors or warnings").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
export type { BrowserContext, Page };
