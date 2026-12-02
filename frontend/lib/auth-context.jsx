"use client";

import { createContext, useContext, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { apiPost } from "@/lib/api";

const AuthContext = createContext(null);

const TOKEN_KEY = "ngw_token";
const USER_KEY = "ngw_user";

function readStoredSession() {
  try {
    // Prefer sessionStorage (short-lived access token); migrate/clear any legacy localStorage token.
    const storedToken = sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY);
    const storedUser = sessionStorage.getItem(USER_KEY) || localStorage.getItem(USER_KEY);
    if (storedToken && storedUser) {
      sessionStorage.setItem(TOKEN_KEY, storedToken);
      sessionStorage.setItem(USER_KEY, storedUser);
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      return { token: storedToken, user: JSON.parse(storedUser) };
    }
  } catch {
    // Storage unavailable
  }
  return { token: null, user: null };
}

function saveSession(jwt, userData) {
  sessionStorage.setItem(TOKEN_KEY, jwt);
  sessionStorage.setItem(USER_KEY, JSON.stringify(userData));
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

function clearSession() {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(() => {
    if (typeof window === "undefined") return { token: null, user: null };
    return readStoredSession();
  });
  const router = useRouter();

  const { user, token } = session;
  const loading = false;

  const finalizeLogin = useCallback((jwt, userData) => {
    saveSession(jwt, userData);
    setSession({ token: jwt, user: userData });
    const target = userData?.role === "admin" ? "/admin/control-center" : "/client";
    router.push(target);
    return userData;
  }, [router]);

  const login = useCallback(async (email, password) => {
    const res = await apiPost("/v1/auth/login", { email, password }, { skipAuthRefresh: true });
    const data = res.data || res;

    if (data?.mfaRequired && data?.mfaToken) {
      return { mfaRequired: true, mfaToken: data.mfaToken, user: data.user };
    }

    const { token: jwt, user: userData } = data;
    if (!jwt) throw new Error("Token tidak diterima dari server");

    return finalizeLogin(jwt, userData);
  }, [finalizeLogin]);

  const verifyMfaLogin = useCallback(async (mfaToken, code) => {
    const res = await apiPost("/v1/auth/mfa/verify-login", { mfaToken, code }, { skipAuthRefresh: true });
    const data = res.data || res;
    const { token: jwt, user: userData } = data;
    if (!jwt) throw new Error("Token tidak diterima dari server");
    return finalizeLogin(jwt, userData);
  }, [finalizeLogin]);

  const logout = useCallback(async () => {
    try {
      await apiPost("/v1/auth/logout", {}, { skipAuthRefresh: true });
    } catch {
      // Ignore network/expired errors on logout; always clear client session.
    }
    clearSession();
    setSession({ token: null, user: null });
    router.push("/login");
  }, [router]);

  const getAuthHeaders = useCallback(() => {
    if (!token) return {};
    return { Authorization: `Bearer ${token}` };
  }, [token]);

  return (
    <AuthContext.Provider value={{ user, token, loading, login, verifyMfaLogin, logout, getAuthHeaders, isAdmin: user?.role === "admin" }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth harus digunakan dalam AuthProvider");
  return ctx;
}

export function getStoredToken() {
  if (typeof window === "undefined") return null;
  return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY);
}
