// The end of a chat session (step 6b-7): logout, or a different person signing in. Pure and injected, so it runs under node:test.
//
// Every turn controller registers a reset here. Ending the session resets all of them (a running stream is aborted, the turns are
// dropped) and clears the maths plug-in's formula cache (B135). Nothing about a question or an answer is kept here.

export interface ChatSession {
  /** Register a reset. Returns the function that removes it again. */
  onEnd(reset: () => void): () => void;
  /** Reset every registered controller and clear the maths cache. A reset that fails does not stop the others. */
  end(): void;
}

export function createChatSession(clearMath: () => void): ChatSession {
  const resets = new Set<() => void>();
  return {
    onEnd(reset) {
      resets.add(reset);
      return () => {
        resets.delete(reset);
      };
    },
    end() {
      for (const reset of [...resets]) {
        try {
          reset();
        } catch {
          // A failing reset must not keep the next person's session from starting clean. Its message may hold anything: dropped.
        }
      }
      try {
        clearMath();
      } catch {
        // The cache holds formulas only; if it cannot be cleared the rest of the reset has still happened.
      }
    },
  };
}
