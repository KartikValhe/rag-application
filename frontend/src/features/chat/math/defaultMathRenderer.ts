import type { RenderMath } from "../render/renderNodes.tsx";
import { createMathRenderer } from "./mathRenderer.tsx";

// The one shared maths plug-in (step 6b-5c). It is created once so its identity is stable: AnswerView rebuilds every block when
// the plug-in changes, and the loaded library and the result cache live inside it. Screens pass this to AnswerView as renderMath.
export const defaultRenderMath: RenderMath = createMathRenderer();
