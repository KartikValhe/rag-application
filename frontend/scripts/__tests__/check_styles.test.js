/**
 * scripts/__tests__/check_styles.test.js
 * ──────────────────────────────────────
 * Unit tests verifying that check-styles.js correctly flags:
 * 1. Components containing inline style attributes (style={{...}}).
 * 2. Code mutating element.style (DOM styles).
 * 3. Components with hardcoded hex colors.
 * 4. Legitimate theme/branding files in the exact allow-list pass.
 */

import { test } from "node:test";
import assert from "node:assert";
import { scanSourceText, EXACT_ALLOWED_HEX_FILES } from "../check-styles.js";

test("Style Guardrail: Clean component passes with zero violations", () => {
  const cleanComponent = `
    import React from "react";
    export const Button = () => (
      <button className="bg-primary hover:bg-primary-hover text-primary-foreground min-h-[44px] px-4 py-2 rounded-md">
        Click Me
      </button>
    );
  `;
  const violations = scanSourceText(cleanComponent, "components/Button.tsx");
  assert.strictEqual(violations.length, 0);
});

test("Style Guardrail: Component with style={{...}} attribute fails", () => {
  const badComponent = `
    import React from "react";
    export const Header = () => (
      <div style={{ backgroundColor: "blue", minHeight: 44 }}>
        <h1>Title</h1>
      </div>
    );
  `;
  const violations = scanSourceText(badComponent, "components/Header.tsx");
  assert.ok(violations.length > 0, "Expected violations for style={{...}}");
  assert.ok(
    violations.some((v) => v.rule.includes("NO inline styles")),
    "Expected violation rule to mention NO inline styles"
  );
});

test("Style Guardrail: Component with style={stylesObj} fails", () => {
  const badComponent = `
    import React from "react";
    export const Box = ({ dynamicStyles }) => (
      <div style={dynamicStyles}>
        Content
      </div>
    );
  `;
  const violations = scanSourceText(badComponent, "components/Box.tsx");
  assert.ok(violations.length > 0, "Expected violation for style={...}");
  assert.ok(violations.some((v) => v.rule.includes("NO inline styles")));
});

test("Style Guardrail: Direct DOM element.style mutation fails", () => {
  const badHook = `
    import { useEffect } from "react";
    export function useBadScrollLock() {
      useEffect(() => {
        document.body.style.overflow = "hidden";
        return () => {
          document.body.style.overflow = "auto";
        };
      }, []);
    }
  `;
  const violations = scanSourceText(badHook, "hooks/useBadScrollLock.ts");
  assert.ok(violations.length >= 2, "Expected violations for document.body.style.overflow");
  assert.ok(
    violations.some((v) => v.rule.includes("NO direct DOM style mutation")),
    "Expected violation rule to mention direct DOM style mutation"
  );
});

test("Style Guardrail: Component containing hardcoded hex colors fails", () => {
  const badColorComponent = `
    import React from "react";
    export const Card = () => (
      <div className="bg-[#1e293b] text-[#ffffff] border border-[#334155]">
        Card Content
      </div>
    );
  `;
  const violations = scanSourceText(badColorComponent, "features/cards/Card.tsx");
  assert.ok(violations.length >= 1, "Expected violations for hardcoded hex colors");
  assert.ok(
    violations.some((v) => v.rule.includes("NO hardcoded hex colors")),
    "Expected violation rule to mention NO hardcoded hex colors"
  );
});

test("Style Guardrail: Allow-listed theme utilities are permitted to define hex colors", () => {
  for (const allowedFile of EXACT_ALLOWED_HEX_FILES) {
    const codeWithHex = `
      export const PALETTE = {
        primary: "#2563eb",
        surface: "#0f172a",
      };
    `;
    const violations = scanSourceText(codeWithHex, allowedFile);
    assert.strictEqual(
      violations.length,
      0,
      `Expected ${allowedFile} to be permitted to contain hex colors`
    );
  }
});


// ---- Step 6b-12a (B126): the MathML attribute displaystyle is not an inline style prop ----
// The exemption is narrow: that exact attribute name, in files under features/chat/math/ only.

test("Style Guardrail: displaystyle on one line passes inside the math folder", () => {
  const code = `<Tag key={key} displaystyle={attr(node, "displaystyle")} scriptlevel={attr(node, "scriptlevel")} />`;
  assert.deepStrictEqual(scanSourceText(code, "features/chat/math/buildElements.tsx"), []);
});

test("Style Guardrail: the same attribute name in another folder still fails", () => {
  const code = `<Tag displaystyle={attr(node, "displaystyle")} />`;
  for (const rel of ["features/chat/render/X.tsx", "features/chat/mathematics/X.tsx", "components/Y.tsx", "features/math/Z.tsx"]) {
    assert.ok(scanSourceText(code, rel).some((v) => v.rule.includes("NO inline styles")), rel);
  }
});

test("Style Guardrail: a real style prop in the math folder still fails, also next to displaystyle", () => {
  const rel = "features/chat/math/buildElements.tsx";
  for (const code of [
    `<div style={{ color: "red" }} />`,
    `<div style={x} />`,
    `<Tag displaystyle={a} style={b} />`,
    `<Tag displaystyle={a} style={{ top: 0 }} />`,
    `<Tag mystyle={b} />`,
  ]) {
    assert.ok(scanSourceText(code, rel).some((v) => v.rule.includes("NO inline styles")), code);
  }
});

test("Style Guardrail: the math folder still gets the other rules (hex colors, DOM style mutation)", () => {
  const rel = "features/chat/math/buildElements.tsx";
  assert.ok(scanSourceText(`const c = "#ff0000";`, rel).some((v) => v.rule.includes("hex")));
  assert.ok(scanSourceText(`el.style.color = "x";`, rel).some((v) => v.rule.includes("DOM style")));
});

test("Style Guardrail: the maths code writes displaystyle on one line (the line-break workaround is gone) and passes the scan", async () => {
  const fs = await import("node:fs");
  const url = new URL("../../src/features/chat/math/buildElements.tsx", import.meta.url);
  const text = fs.readFileSync(url, "utf-8");
  assert.match(text, /displaystyle=\{attr\(node, "displaystyle"\)\}/);
  assert.doesNotMatch(text, /displaystyle=\s*\r?\n/);
  assert.deepStrictEqual(scanSourceText(text, "features/chat/math/buildElements.tsx"), []);
});
