// The two ports and the base address of the mock suite, in one place (the config, the helpers and the mock client read them).
export const VITE_PORT = 5199;
export const MOCK_PORT = 8199;
// The tenant is read from the first label of the host name; Chromium resolves *.localhost to this machine.
export const BASE_URL = `http://acme.localhost:${VITE_PORT}`;
