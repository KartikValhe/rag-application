// Query keys of the chat page (step 6b-6). Every key carries the user id: two people on one browser never share a cache entry.
// A key cannot be built without an id, so a query for "nobody" cannot exist. Logout also clears the whole cache (AuthContext).

function requireUserId(userId: unknown): string {
  if (typeof userId !== "string" || userId.length === 0) throw new Error("A chat query key needs a user id");
  return userId;
}

export const chatKeys = {
  /** Everything of one user's chat. */
  root: (userId: string) => ["chat", requireUserId(userId)] as const,
  /** The classes and subjects the picker offers. */
  scopeClasses: (userId: string) => ["chat", requireUserId(userId), "scope-classes"] as const,
  /** The student's list of chats (step 6b-10, the history). */
  conversations: (userId: string) => ["chat", requireUserId(userId), "conversations"] as const,
  /** One conversation of this student (its class and subject). Removed when the conversation is deleted. */
  conversation: (userId: string, conversationId: string) => ["chat", requireUserId(userId), "conversation", conversationId] as const,
};
