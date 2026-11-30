// The browser feature check of the maths renderer (step 6b-5c). Browsers that draw MathML (Chrome and Edge 109 and later, Safari,
// Firefox) define the MathMLElement interface; older ones (for example Chrome before 109) do not and get the TeX source instead.
// The check reads one global name and touches no page content. It is injectable: createMathRenderer takes its own function.

export function supportsMathML(): boolean {
  return typeof MathMLElement === "function";
}
