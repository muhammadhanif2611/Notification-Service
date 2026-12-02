"use client";

import { useState, useEffect, useCallback } from "react";
import QRCode from "qrcode";
import { Shield, ShieldCheck, ShieldOff, Copy, Check, Loader2, KeyRound, RefreshCw, AlertTriangle, FileClock } from "lucide-react";
import { apiGet, apiPost } from "@/lib/api";
import Alert from "@/components/shared/Alert";

const ACTION_FILTERS = [
  "ALL",
  "LOGIN",
  "LOGIN_MFA",
  "LOGIN_LOCKED",
  "MFA_LOCKED",
  "MFA_ENABLED",
  "MFA_DISABLED",
  "CREATE_VENDOR",
  "UPDATE_VENDOR",
  "ADMIN_SUSPEND_USER",
  "ADMIN_DISCONNECT_WA_SESSION",
  "GENERATE_API_KEY",
];

// Halaman Keamanan, 2FA (TOTP), Security Alerts, dan Audit Log Viewer Admin.
export default function AdminSecurityPage() {
  const [status, setStatus] = useState({ mfaEnabled: false, backupCodesRemaining: 0 });
  const [alerts, setAlerts] = useState({ counts: { lockouts: 0, vendorChanges: 0, adminActions: 0, totalAlerts: 0 }, recent: [] });
  const [auditLogs, setAuditLogs] = useState([]);
  const [actionFilter, setActionFilter] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [logsLoading, setLogsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  const [setupData, setSetupData] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState(null);
  const [enableCode, setEnableCode] = useState("");
  const [backupCodes, setBackupCodes] = useState(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [copiedBackup, setCopiedBackup] = useState(false);

  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const fetchStatusAndAlerts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [mfaRes, alertRes] = await Promise.all([
        apiGet("/v1/auth/mfa/status", { skipDedupe: true }),
        apiGet("/v1/admin/security-alerts?hours=24", { skipDedupe: true }).catch(() => null),
      ]);
      const mfaData = mfaRes?.data || mfaRes;
      setStatus({
        mfaEnabled: Boolean(mfaData?.mfaEnabled),
        backupCodesRemaining: Number(mfaData?.backupCodesRemaining || 0),
      });
      if (alertRes?.data) setAlerts(alertRes.data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchAuditLogs = useCallback(async (selectedAction) => {
    setLogsLoading(true);
    try {
      const params = new URLSearchParams({ limit: "30" });
      if (selectedAction && selectedAction !== "ALL") params.set("action", selectedAction);
      const res = await apiGet(`/v1/admin/audit-logs?${params}`, { skipDedupe: true });
      setAuditLogs(Array.isArray(res?.data) ? res.data : []);
    } catch {
      setAuditLogs([]);
    } finally {
      setLogsLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [mfaRes, alertRes] = await Promise.all([
          apiGet("/v1/auth/mfa/status", { skipDedupe: true }),
          apiGet("/v1/admin/security-alerts?hours=24", { skipDedupe: true }).catch(() => null),
        ]);
        if (cancelled) return;
        const mfaData = mfaRes?.data || mfaRes;
        setStatus({
          mfaEnabled: Boolean(mfaData?.mfaEnabled),
          backupCodesRemaining: Number(mfaData?.backupCodesRemaining || 0),
        });
        if (alertRes?.data) setAlerts(alertRes.data);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const params = new URLSearchParams({ limit: "30" });
        if (actionFilter !== "ALL") params.set("action", actionFilter);
        const res = await apiGet(`/v1/admin/audit-logs?${params}`, { skipDedupe: true });
        if (!cancelled) setAuditLogs(Array.isArray(res?.data) ? res.data : []);
      } catch {
        if (!cancelled) setAuditLogs([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [actionFilter]);

  const handleStartSetup = async () => {
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    setBackupCodes(null);
    try {
      const res = await apiPost("/v1/auth/mfa/setup", {});
      const data = res?.data || res;
      setSetupData(data);
      setQrDataUrl(data?.otpauthUrl ? await QRCode.toDataURL(data.otpauthUrl, { width: 220, margin: 2 }) : null);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnable = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiPost("/v1/auth/mfa/enable", { code: enableCode.trim() });
      const data = res?.data || res;
      setBackupCodes(data?.backupCodes || []);
      setSetupData(null);
      setQrDataUrl(null);
      setEnableCode("");
      setSuccessMsg("Autentikasi Dua Faktor (2FA) berhasil diaktifkan!");
      await fetchStatusAndAlerts();
      await fetchAuditLogs(actionFilter);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisable = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await apiPost("/v1/auth/mfa/disable", {
        password: disablePassword,
        code: disableCode.trim(),
      });
      setDisablePassword("");
      setDisableCode("");
      setBackupCodes(null);
      setSuccessMsg("Autentikasi Dua Faktor (2FA) telah dinonaktifkan.");
      await fetchStatusAndAlerts();
      await fetchAuditLogs(actionFilter);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const copyText = (text, setter) => {
    navigator.clipboard.writeText(text);
    setter(true);
    setTimeout(() => setter(false), 2000);
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-[var(--neutral-border)]">
        <div>
          <h2 className="text-xl font-semibold text-[var(--text-primary)]">Keamanan, 2FA &amp; Audit Log</h2>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Kelola autentikasi dua faktor (TOTP), pantau peringatan keamanan 24 jam terakhir, dan telusuri jejak audit sistem.
          </p>
        </div>
        <button
          onClick={() => { fetchStatusAndAlerts(); fetchAuditLogs(actionFilter); }}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--neutral-border)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors"
        >
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {error && <Alert variant="error" title="Gagal">{error}</Alert>}
      {successMsg && <Alert variant="success">{successMsg}</Alert>}

      {/* Security Alerts Summary (24h) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-[var(--neutral-surface)] border border-[var(--neutral-border)] rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Akun Terkunci (24j)</span>
            <AlertTriangle size={15} className={alerts.counts.lockouts > 0 ? "text-red-500" : "text-[var(--text-muted)]"} />
          </div>
          <p className="text-2xl font-bold text-[var(--text-primary)] mt-1">{alerts.counts.lockouts}</p>
          <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">Percobaan login / MFA gagal berulang</p>
        </div>

        <div className="bg-[var(--neutral-surface)] border border-[var(--neutral-border)] rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Perubahan Vendor SMTP (24j)</span>
            <Shield size={15} className="text-[var(--text-muted)]" />
          </div>
          <p className="text-2xl font-bold text-[var(--text-primary)] mt-1">{alerts.counts.vendorChanges}</p>
          <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">Tambah, ubah, atau hapus vendor email</p>
        </div>

        <div className="bg-[var(--neutral-surface)] border border-[var(--neutral-border)] rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Aksi Sensitif Admin (24j)</span>
            <FileClock size={15} className="text-[var(--text-muted)]" />
          </div>
          <p className="text-2xl font-bold text-[var(--text-primary)] mt-1">{alerts.counts.adminActions}</p>
          <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">Suspend/hapus user, putus WA, nonaktif 2FA</p>
        </div>
      </div>

      {/* 2FA Section */}
      {loading ? (
        <div className="bg-[var(--neutral-surface)] border border-[var(--neutral-border)] rounded-xl p-10 text-center text-sm text-[var(--text-muted)]">
          Memuat status keamanan akun...
        </div>
      ) : (
        <div className="bg-[var(--neutral-surface)] border border-[var(--neutral-border)] rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className={`p-2.5 rounded-xl ${status.mfaEnabled ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-amber-500/10 text-amber-600 dark:text-amber-400"}`}>
                {status.mfaEnabled ? <ShieldCheck size={22} /> : <Shield size={22} />}
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  Status 2FA: {status.mfaEnabled ? "Aktif" : "Belum Aktif"}
                </h3>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  {status.mfaEnabled
                    ? `Kode cadangan tersisa: ${status.backupCodesRemaining} dari 8.`
                    : "Sangat disarankan untuk akun Admin demi mencegah pengambilalihan akun."}
                </p>
              </div>
            </div>

            {!status.mfaEnabled && !setupData && (
              <button
                onClick={handleStartSetup}
                disabled={submitting}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-medium transition-colors disabled:opacity-50"
              >
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
                Aktifkan 2FA Sekarang
              </button>
            )}
          </div>

          {setupData && !status.mfaEnabled && (
            <div className="pt-5 border-t border-[var(--neutral-border)] space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
                <div className="flex flex-col items-center p-4 rounded-xl border border-[var(--neutral-border)] bg-[var(--neutral-bg)]">
                  {qrDataUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={qrDataUrl} alt="QR Code 2FA TOTP" className="w-48 h-48 rounded-lg bg-white p-2" />
                  )}
                  <p className="text-[11px] text-[var(--text-muted)] text-center mt-3">
                    Scan QR code ini menggunakan Google Authenticator / Authy / Microsoft Authenticator.
                  </p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                      Secret Key Manual (jika tidak bisa scan QR)
                    </label>
                    <div className="relative flex items-center">
                      <input
                        type="text"
                        readOnly
                        value={setupData.secret || ""}
                        className="w-full pl-3 pr-20 py-2 text-xs font-mono bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)]"
                      />
                      <button
                        type="button"
                        onClick={() => copyText(setupData.secret, setCopiedSecret)}
                        className="absolute right-1.5 px-2.5 py-1 text-[11px] font-medium bg-[var(--primary)] text-[var(--on-primary)] rounded-md flex items-center gap-1"
                      >
                        {copiedSecret ? <><Check size={12} /> Disalin</> : <><Copy size={12} /> Salin</>}
                      </button>
                    </div>
                  </div>

                  <form onSubmit={handleEnable} className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                        Masukkan 6 Digit Kode Verifikasi
                      </label>
                      <input
                        type="text"
                        required
                        value={enableCode}
                        onChange={(e) => setEnableCode(e.target.value)}
                        placeholder="123456"
                        className="w-full px-3 py-2 text-sm font-mono tracking-wider bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)]"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        disabled={submitting || !enableCode.trim()}
                        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium disabled:opacity-50"
                      >
                        {submitting ? "Memverifikasi..." : "Konfirmasi & Aktifkan"}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setSetupData(null); setQrDataUrl(null); }}
                        className="px-3 py-2 rounded-lg text-xs text-[var(--text-secondary)] hover:bg-[var(--neutral-bg)]"
                      >
                        Batal
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            </div>
          )}

          {backupCodes && backupCodes.length > 0 && (
            <div className="pt-5 border-t border-[var(--neutral-border)] space-y-3">
              <Alert variant="warning" title="Simpan Backup Codes Ini!">
                Backup code hanya ditampilkan satu kali. Gunakan salah satu jika Anda kehilangan akses ke aplikasi Authenticator.
              </Alert>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {backupCodes.map((code) => (
                  <div key={code} className="px-3 py-2 rounded-lg bg-[var(--neutral-bg)] border border-[var(--neutral-border)] text-center font-mono text-xs text-[var(--text-primary)]">
                    {code}
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => copyText(backupCodes.join("\n"), setCopiedBackup)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--neutral-border)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {copiedBackup ? <><Check size={13} /> Semua Kode Disalin</> : <><Copy size={13} /> Salin Semua Backup Codes</>}
              </button>
            </div>
          )}

          {status.mfaEnabled && (
            <form onSubmit={handleDisable} className="pt-5 border-t border-[var(--neutral-border)] space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-red-600 dark:text-red-400">
                <ShieldOff size={15} />
                <span>Nonaktifkan 2FA</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Password Akun</label>
                  <input
                    type="password"
                    required
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    placeholder="Password saat ini"
                    className="w-full px-3 py-2 text-sm bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Kode 2FA / Backup Code</label>
                  <input
                    type="text"
                    required
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value)}
                    placeholder="123456"
                    className="w-full px-3 py-2 text-sm font-mono bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)]"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting || !disablePassword || !disableCode.trim()}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium disabled:opacity-50"
              >
                {submitting ? "Memproses..." : "Nonaktifkan 2FA"}
              </button>
            </form>
          )}
        </div>
      )}

      {/* Audit Log Viewer */}
      <div className="bg-[var(--neutral-surface)] border border-[var(--neutral-border)] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--neutral-border)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Jejak Audit Aktivitas Sistem</h3>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">30 aktivitas keamanan dan administrasi terbaru.</p>
          </div>
          <select
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="px-3 py-1.5 rounded-lg border border-[var(--neutral-border)] bg-[var(--neutral-bg)] text-xs text-[var(--text-primary)]"
          >
            {ACTION_FILTERS.map((act) => (
              <option key={act} value={act}>{act === "ALL" ? "Semua Aksi" : act}</option>
            ))}
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--neutral-bg)] text-[var(--text-secondary)] border-b border-[var(--neutral-border)] uppercase tracking-wider">
              <tr>
                <th className="px-4 py-3">Waktu</th>
                <th className="px-4 py-3">Aksi</th>
                <th className="px-4 py-3">Pengguna</th>
                <th className="px-4 py-3">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--neutral-border)]">
              {logsLoading ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-[var(--text-muted)]">Memuat audit log...</td></tr>
              ) : auditLogs.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-8 text-center text-[var(--text-muted)]">Belum ada catatan audit.</td></tr>
              ) : (
                auditLogs.map((row) => (
                  <tr key={row.id} className="hover:bg-[var(--neutral-bg)]">
                    <td className="px-4 py-3 font-mono whitespace-nowrap text-[var(--text-secondary)]">
                      {row.created_at ? new Date(row.created_at).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-[var(--text-primary)]">{row.action}</td>
                    <td className="px-4 py-3 text-[var(--text-secondary)]">{row.profiles?.email || row.user_id || "Sistem"}</td>
                    <td className="px-4 py-3 text-[var(--text-primary)]">{row.detail || "—"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
