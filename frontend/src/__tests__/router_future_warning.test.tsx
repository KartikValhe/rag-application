// Step 6b-12d (B198): a router with the shared flags prints no React Router warning (the browser console check of the e2e suite is the
// same proof on the real app). The check runs on a BrowserRouter, the router the app uses.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { ROUTER_FUTURE } from "@/routerFuture";

afterEach(() => cleanup());

describe("router future flags", () => {
  it("a BrowserRouter with the shared flags prints nothing to the console", () => {
    const spies = (["warn", "error", "log", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    render(
      <BrowserRouter future={ROUTER_FUTURE}>
        <Routes>
          <Route path="*" element={<p>ok</p>} />
        </Routes>
      </BrowserRouter>,
    );
    expect(screen.getByText("ok")).toBeTruthy();
    for (const spy of spies) expect(spy.mock.calls).toEqual([]);
    vi.restoreAllMocks();
  });
});
