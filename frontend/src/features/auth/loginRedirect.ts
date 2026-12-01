// The saved "where was the visitor heading" link of the login redirect (fix 6b-6b). Pure: no React, no router.
//
// A guard sends a signed-out visitor to /login and saves the page as router state "from", so a student can return to it after
// signing in. When the sign-out was the user's own logout, the page they were on is NOT a place somebody was heading to: saving
// it handed the next person who signed in on that tab a link to the previous person's page. So after a logout the guards save
// nothing, until the login page has been shown (or a sign-in succeeded); after that, a visitor who opens a protected page signed
// out is saved again as before. The mark lives in memory of this tab only.

let loggedOutByUser = false;

/** Called by logout, before the session is dropped and the guards redirect. */
export function markLoggedOutByUser(): void {
  loggedOutByUser = true;
}

/** Called when the login page is shown and when a sign-in succeeds. */
export function clearLoggedOutMark(): void {
  loggedOutByUser = false;
}

/** The router state a guard puts on its redirect to the login page: the page the visitor wanted, or nothing right after a logout. */
export function loginRedirectState(location: unknown): { from: unknown } | undefined {
  return loggedOutByUser ? undefined : { from: location };
}
