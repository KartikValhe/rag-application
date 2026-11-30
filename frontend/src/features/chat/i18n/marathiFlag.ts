// The build flag for frontend-authored Marathi (owner decision of 6b-4).
//
// Name:    VITE_CHAT_MARATHI_UI
// Default: ON in development builds (npm run dev), OFF in production builds (npm run build).
// Turn it on in a production build only after the owner has signed the Marathi off:
//          VITE_CHAT_MARATHI_UI=true npm run build        (any value other than "true" or "false" is ignored)
// Turn it off in development to see what students see today: VITE_CHAT_MARATHI_UI=false npm run dev
//
// Off means: the language switch is hidden and every text written by the frontend (labels and error texts) is English,
// even for a Marathi question. Texts sent by the server are always shown as received.

export interface MarathiFlagEnv {
  DEV?: boolean;
  VITE_CHAT_MARATHI_UI?: string;
}

/** Pure rule. An explicit "true" or "false" wins; otherwise the flag follows the development mode. */
export function marathiUiEnabled(env: MarathiFlagEnv | undefined): boolean {
  if (env?.VITE_CHAT_MARATHI_UI === "true") return true;
  if (env?.VITE_CHAT_MARATHI_UI === "false") return false;
  return env?.DEV === true;
}

/** Reads the build environment on every call (so a test can change it with vi.stubEnv). */
export function isMarathiUiEnabled(): boolean {
  return marathiUiEnabled(import.meta.env as MarathiFlagEnv | undefined);
}
