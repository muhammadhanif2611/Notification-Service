import { API_URL } from "./config.js";

// Wrapper fetch API frontend dengan proteksi in-flight deduplication, auto-refresh session (HttpOnly cookie), dan timeout 30 detik.
const REQUEST_TIMEOUT_MS = 30000;
const TOKEN_KEY = "ngw_token";
const USER_KEY = "ngw_user";
const inFlightRequests = new Map();
let refreshPromise = null;

function readAccessToken() {
  if (typeof window === "undefined") return null;
  return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY);
}

function writeAccessToken(token, user) {
  if (typeof window === "undefined") return;
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  if (user) sessionStorage.setItem(USER_KEY, JSON.stringify(user));
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

function clearClientSession() {
  if (typeof window === "undefined") return;
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

async function tryRefreshAccessToken() {
  if (typeof window === "undefined") return null;
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch(`${API_URL}/v1/auth/refresh`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) return null;
        const json = await res.json().catch(() => null);
        const data = json?.data || json;
        if (data?.token) {
          writeAccessToken(data.token, data.user);
          return data.token;
        }
        return null;
      } catch {
        return null;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

function buildHeaders(options = {}) {
  const headers = { "Content-Type": "application/json" };
  const token = readAccessToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (options.apiKey) headers["x-api-key"] = options.apiKey;
  return headers;
}

async function handleErrorResponse(res) {
  const error = await res.json().catch(() => ({}));
  const message =
    error.error?.message || error.message || `Request gagal (HTTP ${res.status})`;

  if (res.status === 401 && typeof window !== "undefined") {
    const isLoginPage = window.location.pathname.startsWith("/login");
    if (!isLoginPage) {
      clearClientSession();
      window.location.href = "/login?expired=1";
    }
  }

  const apiError = new Error(message);
  apiError.status = res.status;
  apiError.code = error.error?.code;
  throw apiError;
}

async function requestJson(url, init, options = {}, hasRetried = false) {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

    if (response.status === 401 && !hasRetried && !options.skipAuthRefresh && !url.includes("/v1/auth/")) {
      const refreshedToken = await tryRefreshAccessToken();
      if (refreshedToken) {
        const retryInit = {
          ...init,
          headers: {
            ...init.headers,
            Authorization: `Bearer ${refreshedToken}`,
          },
        };
        return await requestJson(url, retryInit, options, true);
      }
    }

    if (!response.ok) await handleErrorResponse(response);
    return await response.json();
  } catch (failure) {
    if (failure.name !== "TimeoutError" && failure.status !== 504) throw failure;
    const outcomeUnknown = init.method !== "GET";
    const error = new Error(
      outcomeUnknown
        ? "Respons server melewati batas waktu. Perubahan mungkin sudah tersimpan. Periksa daftar sebelum mencoba lagi."
        : "Server belum merespons dalam batas waktu. Silakan muat ulang data."
    );
    error.code = "REQUEST_TIMEOUT";
    error.outcomeUnknown = outcomeUnknown;
    throw error;
  }
}

export async function apiGet(path, options = {}) {
  const url = `${API_URL}${path}`;
  const cacheKey = `${path}::${options.apiKey || ""}`;

  if (!options.skipDedupe && inFlightRequests.has(cacheKey)) {
    return inFlightRequests.get(cacheKey);
  }

  const requestPromise = (async () => {
    try {
      return await requestJson(url, {
        method: "GET",
        headers: buildHeaders(options),
        credentials: "include",
      }, options);
    } finally {
      inFlightRequests.delete(cacheKey);
    }
  })();

  if (!options.skipDedupe) {
    inFlightRequests.set(cacheKey, requestPromise);
  }

  return requestPromise;
}

export async function apiPost(path, body, options = {}) {
  return requestJson(`${API_URL}${path}`, {
    method: "POST",
    headers: buildHeaders(options),
    credentials: "include",
    body: JSON.stringify(body),
  }, options);
}

export async function apiPut(path, body, options = {}) {
  return requestJson(`${API_URL}${path}`, {
    method: "PUT",
    headers: buildHeaders(options),
    credentials: "include",
    body: JSON.stringify(body),
  }, options);
}

export async function apiDelete(path, options = {}) {
  return requestJson(`${API_URL}${path}`, {
    method: "DELETE",
    headers: buildHeaders(options),
    credentials: "include",
  }, options);
}
