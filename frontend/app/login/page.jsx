"use client";

import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { Eye, EyeOff, Loader2, Clock, ShieldCheck, ArrowLeft } from "lucide-react";
import CifoLogo from "@/components/shared/CifoLogo";

function SessionNotice({ onNotice }) {
  const searchParams = useSearchParams();

  useEffect(() => {
    if (searchParams.get("reason") === "idle") {
      onNotice("Sesi Anda berakhir karena tidak ada aktivitas selama 30 menit. Silakan masuk kembali.");
    } else if (searchParams.get("expired") === "1") {
      onNotice("Sesi login Anda telah kedaluwarsa. Silakan masuk kembali.");
    }
  }, [searchParams, onNotice]);

  return null;
}

export default function LoginPage() {
  const { login, verifyMfaLogin } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState(null);
  const [mfaCode, setMfaCode] = useState("");
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [sessionNotice, setSessionNotice] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const result = await login(email.trim(), password);
      if (result?.mfaRequired) {
        setMfaChallenge(result);
        setMfaCode("");
      }
    } catch (err) {
      setError(err.message || "Login gagal. Periksa email dan password.");
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSubmit = async (e) => {
    e.preventDefault();
    if (!mfaChallenge?.mfaToken) return;
    setError(null);
    setLoading(true);

    try {
      await verifyMfaLogin(mfaChallenge.mfaToken, mfaCode.trim());
    } catch (err) {
      setError(err.message || "Kode 2FA tidak valid.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--neutral-bg)] px-4 py-6 overflow-y-auto">
      <Suspense fallback={null}>
        <SessionNotice onNotice={setSessionNotice} />
      </Suspense>
      <div className="w-full max-w-sm space-y-6">
        {/* Logo */}
        <div className="flex flex-col items-center gap-3.5">
          <CifoLogo className="h-[72px] w-auto" priority />
          <div className="text-center">
            <h1 className="text-xl font-bold text-[var(--text-primary)]">Notification Gateway</h1>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              {mfaChallenge ? "Verifikasi Autentikasi Dua Faktor (2FA)" : "Masuk ke dashboard untuk melanjutkan"}
            </p>
          </div>
        </div>

        {/* Login Card */}
        <div className="bg-[var(--neutral-surface)] border border-[var(--neutral-border)] rounded-xl p-6 space-y-4">
          {sessionNotice && !mfaChallenge && (
            <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-amber-700 dark:text-amber-400 text-xs">
              <Clock size={14} className="mt-0.5 shrink-0" />
              <span>{sessionNotice}</span>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-lg bg-[var(--status-failed-bg)] border border-[#FECACA] dark:border-red-900 text-[var(--status-failed-text)] text-xs">
              <span className="mt-0.5 shrink-0">&#x2716;</span>
              <span>{error}</span>
            </div>
          )}

          {!mfaChallenge ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="login-email"
                  className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                >
                  Email
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  autoComplete="email"
                  className="w-full px-3 py-2.5 rounded-lg border border-[var(--neutral-border)] bg-[var(--neutral-bg)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:border-transparent transition-shadow"
                />
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Masukkan password"
                    autoComplete="current-password"
                    className="w-full px-3 py-2.5 pr-10 rounded-lg border border-[var(--neutral-border)] bg-[var(--neutral-bg)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)] focus:border-transparent transition-shadow"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors"
                    aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] text-sm font-medium hover:bg-[var(--primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {loading && <Loader2 size={16} className="animate-spin" />}
                {loading ? "Memproses..." : "Masuk"}
              </button>
            </form>
          ) : (
            <form onSubmit={handleMfaSubmit} className="space-y-4">
              <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300 text-xs">
                <ShieldCheck size={16} className="mt-0.5 shrink-0" />
                <span>
                  Masukkan 6 digit kode dari aplikasi Authenticator Anda atau salah satu kode cadangan (backup code).
                </span>
              </div>

              <div>
                <label
                  htmlFor="mfa-code"
                  className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                >
                  Kode Verifikasi 2FA
                </label>
                <input
                  id="mfa-code"
                  type="text"
                  required
                  autoFocus
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="123456 atau XXXX-XXXX"
                  autoComplete="one-time-code"
                  className="w-full px-3 py-2.5 rounded-lg border border-[var(--neutral-border)] bg-[var(--neutral-bg)] text-sm font-mono tracking-wider text-center text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]"
                />
              </div>

              <button
                type="submit"
                disabled={loading || !mfaCode.trim()}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] text-sm font-medium hover:bg-[var(--primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {loading && <Loader2 size={16} className="animate-spin" />}
                {loading ? "Memverifikasi..." : "Verifikasi & Masuk"}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMfaChallenge(null);
                  setMfaCode("");
                  setError(null);
                }}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--neutral-bg)] transition-colors"
              >
                <ArrowLeft size={14} /> Kembali ke login
              </button>
            </form>
          )}

          <p className="text-center text-[11px] text-[var(--text-muted)] leading-relaxed px-2">
            Belum punya akun? Hubungi admin platform untuk dibuatkan kredensial login.
          </p>
        </div>

        <p className="text-center text-xs text-[var(--text-muted)]">
          Notification Gateway Platform &copy; {new Date().getFullYear()}
        </p>
      </div>
    </div>
  );
}
