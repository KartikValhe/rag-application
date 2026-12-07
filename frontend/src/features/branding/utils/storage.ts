/**
 * features/branding/utils/storage.ts
 * ──────────────────────────────────
 * Safe, hardened localStorage persistence for tenant branding.
 * - Storage rule (B199): chat code stores no text; the only chat key is the language code. This module may cache PUBLIC
 *   branding only, under app_branding_<tenant>, and only the fields pickPublicBranding keeps.
 * - Caches ONLY validated tokens and text (NEVER trusts raw cached CSS).
 * - Discards invalid or unknown version caches.
 * - Handles private browsing modes cleanly.
 */

import type { PublicBranding, StoredBrandingCache, DesignTokens } from "../types.ts";
import { isValidHex, RADIUS_ALLOWLIST, FONT_FAMILY_ALLOWLIST } from "./tokens.ts";

const STORAGE_PREFIX = "app_branding_";

export function getBrandingStorageKey(slug: string): string {
  const cleanSlug = (slug || "default").trim().toLowerCase();
  return `${STORAGE_PREFIX}${cleanSlug}`;
}

export function isValidStoredBranding(data: unknown): data is StoredBrandingCache {
  if (!data || typeof data !== "object") return false;
  const d = data as Partial<StoredBrandingCache>;
  if (typeof d.version !== "number" || d.version < 1) return false;
  if (!d.branding || typeof d.branding !== "object") return false;

  const b = d.branding as Partial<PublicBranding>;
  if (typeof b.display_name !== "string") return false;
  if (!b.tokens || typeof b.tokens !== "object") return false;

  const t = b.tokens as Partial<DesignTokens>;
  if (!isValidHex(t.primary) || !isValidHex(t.secondary) || !isValidHex(t.accent)) {
    return false;
  }
  if (!t.radius || !(t.radius in RADIUS_ALLOWLIST)) return false;
  if (!t.font_family || !(t.font_family in FONT_FAMILY_ALLOWLIST)) return false;

  return true;
}

export function getStoredBranding(slug: string): StoredBrandingCache | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return null;
    }
    const key = getBrandingStorageKey(slug);
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;

      const parsed = JSON.parse(raw);
      if (!isValidStoredBranding(parsed)) {
        // Discard invalid or tainted cache
        window.localStorage.removeItem(key);
        return null;
      }
      return parsed;
    } catch {
      // Private browsing or disabled storage
      return null;
    }
  }

/**
 * The public branding fields and nothing else (B199). Whatever else a response carries (a user, an e-mail, a token, asset keys,
 * unknown token fields) is dropped here, so the cache can only ever hold what a school shows on its public login page.
 */
export function pickPublicBranding(branding: PublicBranding): PublicBranding {
  const t = branding.tokens;
  return {
    display_name: branding.display_name,
    tagline: branding.tagline,
    footer_text: branding.footer_text,
    support_email: branding.support_email,
    tokens: { primary: t.primary, secondary: t.secondary, accent: t.accent, radius: t.radius, font_family: t.font_family },
    logo_url: branding.logo_url,
    favicon_url: branding.favicon_url,
    version: branding.version,
  };
}

export function saveStoredBranding(
    slug: string,
    branding: PublicBranding,
    etag?: string | null
  ): void {
    try {
      if (typeof window === "undefined" || !window.localStorage) {
        return;
      }
      const key = getBrandingStorageKey(slug);
      // Hardening: Store only validated structured fields, never raw CSS strings
      const payload: StoredBrandingCache = {
        version: branding.version,
        etag: etag || null,
        branding: pickPublicBranding(branding),
        cachedAt: Date.now(),
      };
      window.localStorage.setItem(key, JSON.stringify(payload));
    } catch {
      // Quota exceeded or private browsing - fail silently
    }
  }

  export function clearStoredBranding(slug: string): void {
    try {
      if (typeof window === "undefined" || !window.localStorage) {
        return;
      }
      const key = getBrandingStorageKey(slug);
      window.localStorage.removeItem(key);
    } catch {
      // Fail silently
    }
  }
