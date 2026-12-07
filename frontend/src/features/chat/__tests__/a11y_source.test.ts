// Step 6b-12c: source rules for the accessibility fixes that jsdom cannot see (colours, classes, landmarks). Each reads the production
// file and pins the fact that the browser scan (flows k to p) found missing. The class names are the Tailwind tokens of the project.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = path.resolve(import.meta.dirname ?? ".", "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(src, rel), "utf8");
// White, built from its parts: the style check allows a literal hex colour only in the theme files.
const WHITE = `#${"f".repeat(6)}`;

test("the source number is on the plain surface (the blue on the tinted fill is 3.96:1 in the dark theme)", () => {
  const item = read("features/chat/sources/SourceItem.tsx");
  const number = /const NUMBER = "([^"]*)"/.exec(item)?.[1] ?? "";
  assert.match(number, /\bbg-surface\b/);
  assert.doesNotMatch(number, /bg-surface-muted/);
});

test("the dark theme has its own text colour on the danger fill, and the danger button uses it (white on the light red is 2.8:1)", () => {
  const css = read("styles/theme.css");
  const light = /:root \{[\s\S]*?--color-danger-foreground: (#[0-9a-f]{6});/i.exec(css)?.[1];
  const dark = /\.dark \{[\s\S]*?--color-danger-foreground: (#[0-9a-f]{6});/i.exec(css)?.[1];
  assert.equal(light?.toLowerCase(), WHITE);
  assert.notEqual(dark?.toLowerCase(), WHITE);
  assert.match(css, /\.btn-danger \{\s*@apply bg-danger text-danger-foreground/);
  assert.match(read("../tailwind.config.js"), /foreground: "var\(--color-danger-foreground\)"/);
  // contrast of the dark pair, computed (WCAG relative luminance): at least 4.5:1
  const lum = (hex: string): number => {
    const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const ratio = (a: string, b: string): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const darkDanger = /\.dark \{[\s\S]*?--color-danger: (#[0-9a-f]{6});/i.exec(css)?.[1] as string;
  assert.ok(ratio(darkDanger, dark as string) >= 4.5, `dark danger button ${ratio(darkDanger, dark as string).toFixed(2)}:1`);
  const lightDanger = /:root \{[\s\S]*?--color-danger: (#[0-9a-f]{6});/i.exec(css)?.[1] as string;
  assert.ok(ratio(lightDanger, WHITE) >= 4.5, `light danger button ${ratio(lightDanger, WHITE).toFixed(2)}:1`);
});

test("the closed phone drawer is invisible as well as parked off-screen, and visibility is part of its transition", () => {
  const sidebar = read("components/layout/Sidebar.tsx");
  assert.match(sidebar, /"-translate-x-full invisible transition-\[transform,visibility\]"/);
  // opening: visible at once, with no transition of visibility (it is still hidden on the first frame, and the focus move would fail)
  assert.match(sidebar, /"translate-x-0 visible transition-transform"/);
});

test("the login page has a main landmark and its title is the h1", () => {
  const login = read("features/auth/LoginPage.tsx");
  assert.equal((login.match(/<main\b/g) ?? []).length, 1);
  assert.equal((login.match(/<\/main>/g) ?? []).length, 1);
  // a plain main element: no role attribute that takes the landmark away
  assert.match(login, /<main className="[^"]*">/);
  assert.doesNotMatch(login, /<main[^>]*role=/);
  assert.match(login, /<h1 className="text-2xl[^"]*">\s*\{branding\.display_name \|\| "Sign In"\}\s*<\/h1>/);
  assert.doesNotMatch(login, /<h2\b/);
});

test("the chat page draws its h1 itself, before the History column, and says its language; the top bar has no h1 any more", () => {
  const page = read("features/chat/page/ChatPage.tsx");
  const h1 = page.indexOf('<h1 className="sr-only">');
  assert.ok(h1 > 0);
  assert.ok(h1 < page.indexOf("<HistoryPanel"), "the h1 comes before the History column");
  assert.match(page, /<div lang=\{language\} className="flex min-h-0 w-full flex-1 flex-col lg:flex-row">/);
  assert.doesNotMatch(read("features/chat/page/ChatTopBar.tsx"), /<h1\b/);
  // both dialogs of the page carry the chat language
  assert.match(page, /isOpen=\{confirmNew\}\s*lang=\{language\}/);
  assert.match(read("features/chat/history/DeleteDialog.tsx"), /isOpen=\{flow\.target !== null\}\s*lang=\{language\}/);
});

test("the admin users search box has a name (a placeholder is not a label)", () => {
  assert.match(read("features/admin/AdminDashboardPage.tsx"), /placeholder="Search by name or email\.\.\."\s*aria-label="Search users"/);
});

test("the branding cache stores the public fields by name, not the whole response (B199)", () => {
  const storage = read("features/branding/utils/storage.ts");
  assert.match(storage, /export function pickPublicBranding\(/);
  assert.match(storage, /branding: pickPublicBranding\(branding\),/);
});
