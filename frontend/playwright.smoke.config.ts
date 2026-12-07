import { defineConfig } from "@playwright/test";
import base from "./playwright.mock.config.ts";

// The smoke subset of the browser suite (step 6b-12d): `npm run test:e2e:smoke`. Same servers, same mock, same guard as the full suite
// (playwright.mock.config.ts); only the choice of tests differs.
//  - desktop project: every test whose title carries @smoke (the base config still keeps the phone-only tests out of it);
//  - phone project: only the tests that carry @smoke-phone (the answered stream and the 44 px checks), not every @smoke test that also
//    has @phone in its title.
// Every @smoke-phone title also carries @smoke; e2e/__tests__/smoke_list.test.ts checks the counts, so a removed tag fails a test.
// One worker, as in the full suite: the mock API keeps one shared state that every test resets, so two workers on one mock would disturb each other.
export default defineConfig({
  ...base,
  projects: (base.projects ?? []).map((project) => (project.name === "phone" ? { ...project, grep: /@smoke-phone/ } : { ...project, grep: /@smoke/ })),
});
