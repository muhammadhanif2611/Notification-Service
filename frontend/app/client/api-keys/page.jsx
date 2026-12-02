"use client";

import { useState } from "react";
import { useApiKeys } from "@/hooks/useApiKeys";
import { useProjectContext } from "@/lib/project-context";
import Modal from "@/components/shared/Modal";
import Alert from "@/components/shared/Alert";
import {
  Key, Plus, Copy, Check, Search, Shield, Clock,
  Filter, Trash2, Lock, Pencil, RefreshCw,
} from "lucide-react";

const ALL_SCOPES = [
  { id: "whatsapp:send", label: "WhatsApp Send" },
  { id: "email:send", label: "Email Send" },
  { id: "broadcast", label: "Broadcast" },
];
const EXPIRY_OPTIONS = [
  { value: "", label: "Tanpa batas waktu" },
  { value: "30", label: "30 hari" },
  { value: "90", label: "90 hari (Rekomendasi)" },
  { value: "180", label: "180 hari" },
  { value: "365", label: "365 hari" },
];

// Halaman manajemen API Key Client untuk membuat, merotasi (regenerate), menonaktifkan, dan menghapus kunci akses.
export default function ApiKeysPage() {
  const { activeProject } = useProjectContext();
  const projectId = activeProject?.id || "";
  const { keys, loading, error, createKey, regenerateKey, deactivateKey, updateKey, deleteKey } = useApiKeys(projectId);

  const [searchTerm, setSearchTerm] = useState("");
  const [modeFilter, setModeFilter] = useState("ALL");

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [labelInput, setLabelInput] = useState("");
  const [modeInput, setModeInput] = useState("production");
  const [allowedIpsInput, setAllowedIpsInput] = useState("");
  const [scopesInput, setScopesInput] = useState(["whatsapp:send", "email:send", "broadcast"]);
  const [expiryDaysInput, setExpiryDaysInput] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [editingKey, setEditingKey] = useState(null);
  const [editName, setEditName] = useState("");
  const [editAllowedIps, setEditAllowedIps] = useState("");
  const [editScopes, setEditScopes] = useState(["whatsapp:send", "email:send", "broadcast"]);
  const [keyToRegenerate, setKeyToRegenerate] = useState(null);
  const [keyToDelete, setKeyToDelete] = useState(null);

  const [createdSecretKey, setCreatedSecretKey] = useState(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [keyToDeactivate, setKeyToDeactivate] = useState(null);

  const parseIps = (raw) =>
    String(raw || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const toggleScope = (setter, current, id) => {
    if (current.includes(id)) {
      if (current.length <= 1) return; // Keep at least 1 scope
      setter(current.filter((s) => s !== id));
    } else {
      setter([...current, id]);
    }
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    if (!labelInput.trim() || !projectId) return;
    setIsSubmitting(true);
    try {
      const expiresAt = expiryDaysInput
        ? new Date(Date.now() + Number(expiryDaysInput) * 86400 * 1000).toISOString()
        : null;
      const result = await createKey(projectId, labelInput.trim(), modeInput, parseIps(allowedIpsInput), scopesInput, expiresAt);
      setIsCreateModalOpen(false);
      setLabelInput("");
      setModeInput("production");
      setAllowedIpsInput("");
      setScopesInput(["whatsapp:send", "email:send", "broadcast"]);
      setExpiryDaysInput("");
      if (result && result.rawApiKey) setCreatedSecretKey(result.rawApiKey);
    } catch (err) {
      console.error("Gagal membuat API Key:", err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmRegenerate = async () => {
    if (!keyToRegenerate) return;
    setIsSubmitting(true);
    try {
      const result = await regenerateKey(keyToRegenerate.id);
      setKeyToRegenerate(null);
      if (result && result.rawApiKey) setCreatedSecretKey(result.rawApiKey);
    } catch (err) {
      console.error("Gagal merotasi API Key:", err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopySecret = () => {
    if (!createdSecretKey) return;
    navigator.clipboard.writeText(createdSecretKey);
    setCopiedSecret(true);
    setTimeout(() => setCopiedSecret(false), 2000);
  };

  const handleConfirmDeactivate = async () => {
    if (!keyToDeactivate) return;
    try {
      await deactivateKey(keyToDeactivate.id);
      setKeyToDeactivate(null);
    } catch (err) {
      console.error("Gagal menonaktifkan API Key:", err);
    }
  };

  const openEdit = (key) => {
    setEditingKey(key);
    setEditName(key.name);
    setEditAllowedIps(Array.isArray(key.allowed_ips) ? key.allowed_ips.join(", ") : "");
    setEditScopes(Array.isArray(key.scopes) && key.scopes.length > 0 ? key.scopes : ["whatsapp:send", "email:send", "broadcast"]);
  };

  const handleConfirmEdit = async (e) => {
    e.preventDefault();
    if (!editName.trim()) return;
    try {
      await updateKey(editingKey.id, { name: editName.trim(), allowedIps: parseIps(editAllowedIps), scopes: editScopes });
      setEditingKey(null);
    } catch (err) {
      console.error("Gagal mengedit API Key:", err);
    }
  };

  const handleConfirmDelete = async () => {
    if (!keyToDelete) return;
    try {
      await deleteKey(keyToDelete.id);
      setKeyToDelete(null);
    } catch (err) {
      console.error("Gagal menghapus API Key:", err);
    }
  };

  const filteredKeys = keys.filter((key) => {
    const matchesSearch =
      (key.name || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
      (key.key_preview || "").toLowerCase().includes(searchTerm.toLowerCase());
    const matchesMode = modeFilter === "ALL" || (key.environment || "").toUpperCase() === modeFilter;
    return matchesSearch && matchesMode;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-[var(--neutral-border)]">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-[var(--text-primary)]">Kelola API Key</h1>
            <span className="px-2.5 py-0.5 text-xs font-medium rounded-full bg-[var(--client-badge-bg)] text-[var(--client-badge-text)]">
              {activeProject?.name || "Tanpa Aplikasi"}
            </span>
          </div>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Gunakan API Key untuk autentikasi request dari aplikasi Anda ke Notification Gateway.
          </p>
        </div>
        <button
          disabled={!activeProject || !activeProject.is_active}
          onClick={() => setIsCreateModalOpen(true)}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] font-medium text-sm rounded-lg transition-colors shadow-xs focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
          title={activeProject && !activeProject.is_active ? "Aplikasi belum disetujui oleh Admin" : "Buat API Key Baru"}
        >
          <Plus className="w-4 h-4" />
          Buat API Key Baru
        </button>
      </div>

      {activeProject && !activeProject.is_active && (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-start gap-3 text-amber-700 dark:text-amber-300">
          <Clock className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="text-xs leading-relaxed">
            <span className="font-semibold text-sm block mb-0.5">Aplikasi Ini Menunggu Persetujuan Admin</span>
            Status aplikasi <strong>{activeProject.name}</strong> masih dalam peninjauan oleh Admin Platform. Kredensial API Key pertama akan diterbitkan secara otomatis setelah Admin menyetujui aplikasi ini.
          </div>
        </div>
      )}

      {error && (
        <Alert variant="error" title="Terjadi kesalahan">
          {error}
        </Alert>
      )}

      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-[var(--neutral-surface)] p-3 rounded-xl border border-[var(--neutral-border)] shadow-xs">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            placeholder="Cari label atau key..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-4 py-2 text-sm bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Filter className="w-4 h-4 text-[var(--text-muted)]" />
          <span className="text-xs font-medium text-[var(--text-secondary)]">Mode:</span>
          <div className="inline-flex p-1 bg-[var(--neutral-bg)] rounded-lg text-xs font-medium border border-[var(--neutral-border)]">
            {["ALL", "PRODUCTION", "SANDBOX"].map((m) => (
              <button
                key={m}
                onClick={() => setModeFilter(m)}
                className={`px-3 py-1.5 rounded-md transition-all ${
                  modeFilter === m
                    ? "bg-[var(--neutral-surface)] text-[var(--text-primary)] shadow-xs font-semibold"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {m === "ALL" ? "Semua" : m}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="bg-[var(--neutral-surface)] rounded-xl border border-[var(--neutral-border)] shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[var(--neutral-bg)] text-[var(--text-secondary)] border-b border-[var(--neutral-border)] text-xs font-semibold uppercase tracking-wider">
              <tr>
                <th className="px-6 py-3.5">Label</th>
                <th className="px-6 py-3.5">API Key</th>
                <th className="px-6 py-3.5">Mode</th>
                <th className="px-6 py-3.5">Dibuat</th>
                <th className="px-6 py-3.5">Status</th>
                <th className="px-6 py-3.5 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--neutral-border)]">
              {loading && keys.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-[var(--text-muted)]">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <div className="w-6 h-6 border-2 border-[var(--primary)] border-t-transparent rounded-full animate-spin" />
                      <span>Memuat daftar API Key...</span>
                    </div>
                  </td>
                </tr>
              ) : filteredKeys.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center">
                    <div className="max-w-sm mx-auto flex flex-col items-center text-center">
                      <div className="w-12 h-12 rounded-full bg-[var(--neutral-bg)] border border-[var(--neutral-border)] flex items-center justify-center text-[var(--text-muted)] mb-3">
                        <Key className="w-6 h-6" />
                      </div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">Tidak Ada API Key</h3>
                      <p className="text-xs text-[var(--text-secondary)] mt-1 mb-4">
                        {searchTerm || modeFilter !== "ALL"
                          ? "Tidak ada API Key yang cocok dengan filter pencarian."
                          : "Buat API Key pertama Anda untuk mulai mengirim notifikasi."}
                      </p>
                      {!searchTerm && modeFilter === "ALL" && (
                        <button
                          onClick={() => setIsCreateModalOpen(true)}
                          className="px-3.5 py-2 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] font-medium text-xs rounded-lg transition-colors"
                        >
                          Buat API Key Sekarang
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                filteredKeys.map((item) => (
                  <tr key={item.id} className="hover:bg-[var(--neutral-bg)] transition-colors">
                    <td className="px-6 py-4 font-medium text-[var(--text-primary)]">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`w-2 h-2 rounded-full ${item.is_active ? "bg-emerald-500" : "bg-[var(--text-muted)]"}`} />
                        <span>{item.name}</span>
                        {Array.isArray(item.allowed_ips) && item.allowed_ips.length > 0 && (
                          <span
                            title={`IP Whitelist: ${item.allowed_ips.join(", ")}`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono rounded bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20"
                          >
                            IP: {item.allowed_ips.length}
                          </span>
                        )}
                        {Array.isArray(item.scopes) && item.scopes.length < 3 && (
                          <span
                            title={`Scopes: ${item.scopes.join(", ")}`}
                            className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono rounded bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20"
                          >
                            {item.scopes.length} scope
                          </span>
                        )}
                        {item.expires_at && (
                          <span
                            title={`Berlaku hingga ${new Date(item.expires_at).toLocaleDateString("id-ID")}`}
                            className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20"
                          >
                            Exp: {new Date(item.expires_at).toLocaleDateString("id-ID", { day: "numeric", month: "short" })}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 font-mono text-xs text-[var(--text-secondary)]">
                      {item.key_prefix}{item.key_preview}
                    </td>
                    <td className="px-6 py-4">
                      {(item.environment || "").toUpperCase() === "SANDBOX" ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-md bg-[var(--status-queued-bg)] text-[var(--status-queued-text)] border border-[var(--neutral-border)]">
                          <Shield className="w-3 h-3" />SANDBOX
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-md bg-[var(--status-delivered-bg)] text-[var(--status-delivered-text)] border border-[var(--neutral-border)]">
                          <Shield className="w-3 h-3" />PRODUCTION
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-xs text-[var(--text-secondary)]">
                      <div className="flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                        {new Date(item.created_at).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      {item.is_active ? (
                        <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full bg-[var(--status-delivered-bg)] text-[var(--status-delivered-text)]">Aktif</span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full bg-[var(--neutral-bg)] text-[var(--text-secondary)] border border-[var(--neutral-border)]">Nonaktif</span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <button
                          onClick={() => openEdit(item)}
                          title="Edit nama API Key"
                          className="p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--neutral-bg)] rounded-md transition-colors"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        {item.is_active && (
                          <button
                            onClick={() => setKeyToRegenerate(item)}
                            title="Rotasi / Regenerate API Key"
                            className="p-1.5 text-blue-600 hover:text-blue-700 dark:text-blue-400 hover:bg-blue-500/10 rounded-md transition-colors"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {item.is_active && (
                          <button
                            onClick={() => setKeyToDeactivate(item)}
                            title="Nonaktifkan API Key"
                            className="p-1.5 text-amber-600 hover:text-amber-700 dark:text-amber-400 hover:bg-amber-500/10 rounded-md transition-colors"
                          >
                            <Lock className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => setKeyToDelete(item)}
                          title="Hapus API Key permanen"
                          className="p-1.5 text-red-600 hover:text-red-700 dark:text-red-400 hover:bg-red-500/10 rounded-md transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal isOpen={isCreateModalOpen} onClose={() => setIsCreateModalOpen(false)} title="Buat API Key Baru" maxWidth="max-w-md">
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <div className="p-3 rounded-lg bg-[var(--neutral-bg)] border border-[var(--neutral-border)]">
            <p className="text-[11px] font-medium text-[var(--text-muted)]">Aplikasi</p>
            <p className="text-sm font-semibold text-[var(--text-primary)]">{activeProject?.name || "-"}</p>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Nama / Label API Key</label>
            <input
              type="text"
              required
              placeholder="Misal: Backend Utama Production"
              value={labelInput}
              onChange={(e) => setLabelInput(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)] focus:outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Mode Operasi</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setModeInput("production")}
                className={`p-3 rounded-xl border text-left transition-all ${
                  modeInput === "production"
                    ? "border-[var(--primary)] bg-[var(--neutral-bg)] ring-1 ring-[var(--primary)]"
                    : "border-[var(--neutral-border)] bg-[var(--neutral-bg)] hover:border-[var(--text-muted)]"
                }`}
              >
                <div className="font-semibold text-xs flex items-center justify-between w-full text-[var(--text-primary)]">
                  <span>PRODUCTION</span>
                  {modeInput === "production" && <Check className="w-3.5 h-3.5 text-emerald-500" />}
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] mt-1">
                  Prefiks <code className="font-mono">ngw_prod_</code> untuk pengiriman sungguhan.
                </p>
              </button>
              <button
                type="button"
                onClick={() => setModeInput("sandbox")}
                className={`p-3 rounded-xl border text-left transition-all ${
                  modeInput === "sandbox"
                    ? "border-[var(--primary)] bg-[var(--neutral-bg)] ring-1 ring-[var(--primary)]"
                    : "border-[var(--neutral-border)] bg-[var(--neutral-bg)] hover:border-[var(--text-muted)]"
                }`}
              >
                <div className="font-semibold text-xs flex items-center justify-between w-full text-[var(--text-primary)]">
                  <span>SANDBOX</span>
                  {modeInput === "sandbox" && <Check className="w-3.5 h-3.5 text-amber-500" />}
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] mt-1">
                  Prefiks <code className="font-mono">ngw_sand_</code> untuk pengujian aman (mock).
                </p>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">IP Whitelist (Opsional, pisahkan koma)</label>
            <input
              type="text"
              placeholder="Misal: 203.0.113.10, 10.0.0.0/24 (kosong = semua IP)"
              value={allowedIpsInput}
              onChange={(e) => setAllowedIpsInput(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)] focus:outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Izin Akses (Scopes)</label>
            <div className="flex flex-wrap gap-2">
              {ALL_SCOPES.map((sc) => (
                <label key={sc.id} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--neutral-border)] bg-[var(--neutral-bg)] text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={scopesInput.includes(sc.id)}
                    onChange={() => toggleScope(setScopesInput, scopesInput, sc.id)}
                  />
                  <span>{sc.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Masa Berlaku API Key</label>
            <select
              value={expiryDaysInput}
              onChange={(e) => setExpiryDaysInput(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)]"
            >
              {EXPIRY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>

          <div className="sticky bottom-0 z-10 -mx-4 sm:-mx-6 -mb-4 px-4 sm:px-6 py-3 bg-[var(--neutral-surface)] border-t border-[var(--neutral-border)] flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => setIsCreateModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--neutral-bg)] rounded-lg transition-colors"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !labelInput.trim() || !projectId}
              className="px-4 py-2 text-xs font-medium bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-[var(--on-primary)] rounded-lg transition-colors flex items-center gap-1.5"
            >
              {isSubmitting ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                  Membuat...
                </>
              ) : (
                "Buat Key Sekarang"
              )}
            </button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={!!createdSecretKey} onClose={() => setCreatedSecretKey(null)} title="Simpan API Key Anda" maxWidth="max-w-lg">
        <div className="space-y-4">
          <Alert variant="warning" title="Kunci ini HANYA ditampilkan 1 kali">
            Demi keamanan, kunci mentah tidak disimpan di database (hanya hash bcrypt). Jika hilang, buat atau rotasi API Key kembali.
          </Alert>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">API Key Mentah (Secret Key)</label>
            <div className="relative flex items-center">
              <input
                type="text"
                readOnly
                value={createdSecretKey || ""}
                className="w-full pl-3.5 pr-24 py-2.5 text-xs font-mono bg-[var(--neutral-bg)] text-emerald-600 dark:text-emerald-400 border border-[var(--neutral-border)] rounded-lg focus:outline-none"
              />
              <button
                onClick={handleCopySecret}
                className="absolute right-2 px-3 py-1.5 text-xs font-medium bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] rounded-md transition-colors flex items-center gap-1.5"
              >
                {copiedSecret ? (
                  <>
                    <Check className="w-3.5 h-3.5" />Disalin!
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />Salin
                  </>
                )}
              </button>
            </div>
          </div>
          <div className="pt-4 border-t border-[var(--neutral-border)] flex justify-end">
            <button
              onClick={() => setCreatedSecretKey(null)}
              className="px-5 py-2.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] font-semibold text-xs rounded-lg transition-colors"
            >
              Saya Sudah Menyimpan Key Ini
            </button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={!!editingKey} onClose={() => setEditingKey(null)} title="Edit API Key" maxWidth="max-w-md">
        <form onSubmit={handleConfirmEdit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Nama / Label API Key</label>
            <input
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)] focus:outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">IP Whitelist (Opsional, pisahkan koma)</label>
            <input
              type="text"
              placeholder="Misal: 203.0.113.10, 10.0.0.0/24"
              value={editAllowedIps}
              onChange={(e) => setEditAllowedIps(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-[var(--neutral-bg)] border border-[var(--neutral-border)] rounded-lg text-[var(--text-primary)] focus:outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">Izin Akses (Scopes)</label>
            <div className="flex flex-wrap gap-2">
              {ALL_SCOPES.map((sc) => (
                <label key={sc.id} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--neutral-border)] bg-[var(--neutral-bg)] text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editScopes.includes(sc.id)}
                    onChange={() => toggleScope(setEditScopes, editScopes, sc.id)}
                  />
                  <span>{sc.label}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setEditingKey(null)}
              className="px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--neutral-bg)] rounded-lg transition-colors"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={!editName.trim()}
              className="px-4 py-2 text-xs font-medium bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-[var(--on-primary)] rounded-lg transition-colors"
            >
              Simpan Perubahan
            </button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={!!keyToRegenerate} onClose={() => setKeyToRegenerate(null)} title="Rotasi / Regenerate API Key?" maxWidth="max-w-sm">
        <div className="space-y-4">
          <Alert variant="warning">
            API Key <span className="font-semibold">&quot;{keyToRegenerate?.name}&quot;</span> yang lama akan langsung dinonaktifkan dan diganti dengan kunci baru.
          </Alert>
          <div className="flex items-center justify-end gap-2.5">
            <button
              onClick={() => setKeyToRegenerate(null)}
              className="px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--neutral-bg)] rounded-lg transition-colors"
            >
              Batal
            </button>
            <button
              onClick={handleConfirmRegenerate}
              disabled={isSubmitting}
              className="px-3.5 py-2 text-xs font-medium bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-[var(--on-primary)] rounded-lg transition-colors"
            >
              {isSubmitting ? "Memproses..." : "Ya, Regenerate"}
            </button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={!!keyToDeactivate} onClose={() => setKeyToDeactivate(null)} title="Nonaktifkan API Key?" maxWidth="max-w-sm">
        <div className="space-y-4">
          <Alert variant="warning">
            API Key <span className="font-semibold">&quot;{keyToDeactivate?.name}&quot;</span> akan ditolak sistem untuk semua request selanjutnya. Tindakan ini tidak dapat dibatalkan.
          </Alert>
          <div className="flex items-center justify-end gap-2.5">
            <button
              onClick={() => setKeyToDeactivate(null)}
              className="px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--neutral-bg)] rounded-lg transition-colors"
            >
              Batal
            </button>
            <button
              onClick={handleConfirmDeactivate}
              className="px-3.5 py-2 text-xs font-medium bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors"
            >
              Ya, Nonaktifkan
            </button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={!!keyToDelete} onClose={() => setKeyToDelete(null)} title="Hapus API Key" maxWidth="max-w-sm">
        <div className="space-y-4">
          <Alert variant="error">
            Yakin menghapus API Key <span className="font-semibold">&quot;{keyToDelete?.name}&quot;</span> secara permanen? Aplikasi yang memakai key ini akan berhenti berfungsi.
          </Alert>
          <div className="flex items-center justify-end gap-2.5">
            <button
              onClick={() => setKeyToDelete(null)}
              className="px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--neutral-bg)] rounded-lg transition-colors"
            >
              Batal
            </button>
            <button
              onClick={handleConfirmDelete}
              className="px-3.5 py-2 text-xs font-medium bg-red-600 hover:bg-red-700 text-white rounded-lg transition-colors"
            >
              Ya, Hapus Permanen
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
