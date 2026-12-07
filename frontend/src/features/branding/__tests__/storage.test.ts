// Step 6b-12c, B199: the public branding cache (app_branding_<tenant>) is the one thing besides the chat language code that the browser keeps
// for this application's chat screens. The owner allowed it, for PUBLIC branding only. These tests pin what goes under that key: exactly the
// public branding fields, nothing from the signed-in person (no user, e-mail, token) and nothing from the chat.
import test from "node:test";
import assert from "node:assert/strict";
import { clearStoredBranding, getBrandingStorageKey, getStoredBranding, saveStoredBranding } from "../utils/storage.ts";
import { DEFAULT_BRANDING, type PublicBranding } from "../types.ts";

class FakeStorage {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
}

function withStorage<T>(run: (storage: FakeStorage) => T): T {
  const storage = new FakeStorage();
  const g = globalThis as unknown as { window?: unknown };
  const before = g.window;
  g.window = { localStorage: storage };
  try {
    return run(storage);
  } finally {
    g.window = before;
  }
}

/** The public fields of a school's branding, and nothing else (PublicBranding in types.ts). */
const PUBLIC_FIELDS = ["display_name", "favicon_url", "footer_text", "logo_url", "support_email", "tagline", "tokens", "version"];
const TOKEN_FIELDS = ["accent", "font_family", "primary", "radius", "secondary"];

const PUBLIC: PublicBranding = {
  display_name: "Mock School",
  tagline: "Fake data",
  footer_text: "Footer",
  support_email: "support@mock.invalid",
  tokens: { ...DEFAULT_BRANDING.tokens },
  logo_url: null,
  favicon_url: null,
  version: 3,
};

test("the key is app_branding_<tenant> and nothing else is written", () => {
  withStorage((storage) => {
    saveStoredBranding("Acme", PUBLIC, '"etag-1"');
    assert.deepEqual(storage.keys(), ["app_branding_acme"]);
    assert.equal(getBrandingStorageKey("  Acme "), "app_branding_acme");
  });
});

test("what is stored is the envelope and the public branding fields, no more", () => {
  withStorage((storage) => {
    saveStoredBranding("acme", PUBLIC, '"etag-1"');
    const stored = JSON.parse(storage.getItem("app_branding_acme") as string) as Record<string, unknown>;
    assert.deepEqual(Object.keys(stored).sort(), ["branding", "cachedAt", "etag", "version"]);
    const branding = stored.branding as Record<string, unknown>;
    assert.deepEqual(Object.keys(branding).sort(), PUBLIC_FIELDS);
    assert.deepEqual(Object.keys(branding.tokens as object).sort(), TOKEN_FIELDS);
    assert.deepEqual(branding, PUBLIC);
  });
});

test("fields the server was never asked to share are not stored, even when a response carries them (user, e-mail, token, chat, asset keys)", () => {
  withStorage((storage) => {
    const polluted = {
      ...PUBLIC,
      user_email: "student.one@mock.invalid",
      access_token: "FAKE-ACCESS-TOKEN-0000",
      refresh_token: "FAKE-REFRESH-TOKEN-0000",
      conversation_text: "What is encapsulation?",
      logo_key: "tenants/aaaa/logo.png",
      updated_at: "2026-12-07T10:00:00Z",
      tokens: { ...PUBLIC.tokens, injected_css: "body{display:none}" },
    } as unknown as PublicBranding;
    saveStoredBranding("acme", polluted, null);
    const raw = storage.getItem("app_branding_acme") as string;
    const stored = JSON.parse(raw) as { branding: Record<string, unknown> };
    assert.deepEqual(Object.keys(stored.branding).sort(), PUBLIC_FIELDS);
    assert.deepEqual(Object.keys(stored.branding.tokens as object).sort(), TOKEN_FIELDS);
    assert.doesNotMatch(raw, /user_email|student\.one|access_token|refresh_token|FAKE-|conversation|encapsulation|logo_key|tenants\/|injected_css|display:none/);
  });
});

test("the cache round-trips: what is read back is the public branding that was saved", () => {
  withStorage(() => {
    saveStoredBranding("acme", PUBLIC, '"etag-2"');
    const back = getStoredBranding("acme");
    assert.deepEqual(back?.branding, PUBLIC);
    assert.equal(back?.etag, '"etag-2"');
    assert.equal(back?.version, 3);
    clearStoredBranding("acme");
    assert.equal(getStoredBranding("acme"), null);
  });
});

test("the default branding (what a first visit uses) has only public fields too", () => {
  assert.deepEqual(Object.keys(DEFAULT_BRANDING).sort(), PUBLIC_FIELDS);
});
