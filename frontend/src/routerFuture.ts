// The React Router v7 future flags the app has opted in to (step 6b-12d, backlog B198). They are exactly the two that React Router 6.30
// names in its development warnings; no others. One place, so the router and the tests agree.
//  - v7_startTransition: router state updates are wrapped in React.startTransition.
//  - v7_relativeSplatPath: a relative link or path inside a splat route resolves from the splat's parent, as in v7.
export const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true } as const;
