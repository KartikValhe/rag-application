// The one chat session of this browser tab (step 6b-7). AuthContext ends it on logout and on login; every turn controller listens.
import { defaultRenderMath } from "../math/defaultMathRenderer.ts";
import { createChatSession } from "./chatSessionCore.ts";

export const chatSession = createChatSession(() => defaultRenderMath.clear());
