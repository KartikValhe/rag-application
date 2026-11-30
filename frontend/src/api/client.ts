import axios, { AxiosError, InternalAxiosRequestConfig } from "axios";

// In-memory token storage (XSS safe; refresh token is in HttpOnly cookie)
let accessToken: string | null = null;
let platformToken: string | null = null;

export const setAccessToken = (token: string | null) => {
  accessToken = token;
};

export const getAccessToken = (): string | null => accessToken;

export const setPlatformToken = (token: string | null) => {
  platformToken = token;
  if (token) {
    sessionStorage.setItem("platform_token", token);
  } else {
    sessionStorage.removeItem("platform_token");
  }
};

export const getPlatformToken = (): string | null => {
  if (!platformToken) {
    platformToken = sessionStorage.getItem("platform_token");
  }
  return platformToken;
};

/**
 * Resolves current tenant slug from:
 * 1. Subdomain: {slug}.platform.local
 * 2. URL search param: ?tenant={slug}
 * 3. Local storage cached value
 */
export const getTenantSlug = (): string => {
  const host = window.location.hostname.toLowerCase();
  if (host.endsWith(".localhost")) {
    const sub = host.slice(0, -".localhost".length);
    if (sub && sub !== "www") {
      return sub;
    }
  }
  const parts = host.split(".");
  if (parts.length > 2 && parts[0] !== "www") {
    return parts[0];
  }
  const searchParams = new URLSearchParams(window.location.search);
  const paramSlug = searchParams.get("tenant") || searchParams.get("tenant_slug");
  if (paramSlug) {
    localStorage.setItem("tenant_slug", paramSlug);
    return paramSlug;
  }
  return localStorage.getItem("tenant_slug") || "acme";
};

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_URL || "/api/v1",
  timeout: 15000, // 15s timeout to prevent hanging UI
  withCredentials: true, // Sends and receives HttpOnly cookies (refresh_token)
  headers: {
    "X-Requested-With": "XMLHttpRequest",
  },
});
apiClient.defaults.headers.common["X-Requested-With"] = "XMLHttpRequest";

// Request interceptor: attach bearer token and tenant header
apiClient.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  config.headers.set("X-Requested-With", "XMLHttpRequest");
  // If request is directed to /platform, use platformToken
  const isPlatform = config.url?.includes("/platform");
  const token = isPlatform ? getPlatformToken() : getAccessToken();

  if (token) {
    config.headers.set("Authorization", `Bearer ${token}`);
  }

  // Attach tenant slug header in development or cross-origin scenarios
  const slug = getTenantSlug();
  if (slug && !isPlatform) {
    config.headers.set("X-Tenant-Slug", slug);
  }

  return config;
});

// Single-flight access-token refresh. Shared by the axios 401 interceptor below and by the stream client (fetch).
// - Concurrent callers share one in-flight POST /auth/refresh and all get the same result.
// - Success: stores the new access token and resolves with it.
// - Failure: clears the access token once (the session is over; AuthContext reads the token to decide if the user is logged in),
//   then every caller gets the same rejection. Nothing is retried here, and the logout endpoint is not called.
// - The rejection is the raw axios error. It carries the request headers (including the old Bearer token),
//   so callers must convert it and never log it or show its text.
let refreshInFlight: Promise<string> | null = null;

export const refreshAccessToken = (): Promise<string> => {
  if (!refreshInFlight) {
    refreshInFlight = apiClient
      .post<{ access_token: string }>("/auth/refresh")
      .then((response) => {
        const newToken = response.data?.access_token;
        if (typeof newToken !== "string" || newToken === "") {
          throw new Error("Token refresh returned no access token");
        }
        setAccessToken(newToken);
        return newToken;
      })
      .catch((refreshErr: unknown) => {
        setAccessToken(null);
        throw refreshErr;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
};

// Response interceptor: auto-refresh access token on 401
apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & {
      _retry?: boolean;
    };

    if (!error.response || error.response.status !== 401 || !originalRequest) {
      return Promise.reject(error);
    }

    // Do not attempt refresh on auth entry routes
    if (
      originalRequest.url?.includes("/auth/login") ||
      originalRequest.url?.includes("/auth/register") ||
      originalRequest.url?.includes("/auth/refresh") ||
      originalRequest.url?.includes("/platform/auth/login")
    ) {
      return Promise.reject(error);
    }

    if (originalRequest._retry) {
      return Promise.reject(error);
    }

    // Only the request that starts a refresh is flagged as retried (as before the extraction).
    if (!refreshInFlight) {
      originalRequest._retry = true;
    }
    const newToken = await refreshAccessToken();
    originalRequest.headers.set("Authorization", `Bearer ${newToken}`);
    return apiClient(originalRequest);
  }
);

