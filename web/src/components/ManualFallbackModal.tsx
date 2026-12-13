"use client";

import { useState } from "react";
import type { StudioAiTextJobView } from "@/lib/studio-adapter";
import type { StudioFallbackPolicyDto } from "@/lib/supabase/studio-repository";

export interface ManualFallbackDrainingInfo {
  attemptStatus: "failed" | "draining" | null;
  providerTerminationState:
    | "not_started"
    | "confirmed_stopped"
    | "unconfirmed"
    | null;
  drainUntil: string | null;
}

interface ManualFallbackModalProps {
  job: StudioAiTextJobView;
  policy: StudioFallbackPolicyDto;
  idempotencyKey: string;
  isSubmitting: boolean;
  errorMessage: string | null;
  successMessage?: string | null;
  drainingInfo?: ManualFallbackDrainingInfo | null;
  onConfirm: (payload: {
    jobId: string;
    idempotencyKey: string;
    ceoFallbackApproved: true;
    reason: string;
  }) => void;
  onClose: () => void;
}

function formatIsoTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  const iso = parsed.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

export function ManualFallbackModal({
  job,
  policy,
  idempotencyKey,
  isSubmitting,
  errorMessage,
  successMessage = null,
  drainingInfo = null,
  onConfirm,
  onClose,
}: ManualFallbackModalProps) {
  const [approved, setApproved] = useState(false);
  const [reason, setReason] = useState("");

  const trimmedReason = reason.trim();
  const nextAttemptNumber = Math.min(
    policy.maxAttemptsPerJob,
    job.fallbackCount + 1
  );
  const hasValidKey =
    idempotencyKey.trim().length >= 8 && idempotencyKey.trim().length <= 128;
  const canSubmit =
    Boolean(job.id) &&
    hasValidKey &&
    approved &&
    trimmedReason.length > 0 &&
    trimmedReason.length <= 500 &&
    !isSubmitting;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    onConfirm({
      jobId: job.id,
      idempotencyKey: idempotencyKey.trim(),
      ceoFallbackApproved: true,
      reason: trimmedReason,
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-fallback-modal-title"
      data-testid="manual-fallback-modal"
      className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) onClose();
      }}
    >
      <div className="ch-surface bg-[var(--ch-channel-surface)] text-[var(--ch-channel-text)] border border-[var(--ch-approval-yellow)]/65 shadow-[var(--ch-shadow-panel)] rounded-[var(--ch-radius-md)] w-full max-w-md max-h-[90dvh] overflow-y-auto p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--ch-channel-border)]">
          <span
            id="manual-fallback-modal-title"
            className="ch-font-display text-[10px] text-[var(--ch-approval-yellow)]"
          >
            PERSETUJUAN MANUAL 3-TIER FALLBACK
          </span>
          <button
            type="button"
            data-testid="manual-fallback-close-btn"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Tutup modal manual fallback"
            className="ch-btn px-2 py-1 text-xs font-semibold text-[var(--ch-channel-text-muted)] hover:text-[var(--ch-channel-text)] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            ✕
          </button>
        </div>

        {/* Job & Attempt Metadata */}
        <div className="rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] p-2.5 text-[11px] space-y-1.5">
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
            <dt className="text-[var(--ch-channel-text-muted)]">Job ID</dt>
            <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)] break-all">
              {job.id}
            </dd>

            <dt className="text-[var(--ch-channel-text-muted)]">Agent</dt>
            <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)]">
              {job.agentId}
            </dd>

            <dt className="text-[var(--ch-channel-text-muted)]">Episode ID</dt>
            <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)] break-all">
              {job.episodeId}
            </dd>

            <dt className="text-[var(--ch-channel-text-muted)]">Percobaan</dt>
            <dd className="ch-font-meta text-right text-[10px] font-semibold text-[var(--ch-approval-yellow)]">
              Attempt ke-{nextAttemptNumber} dari {policy.maxAttemptsPerJob}
            </dd>

            <dt className="text-[var(--ch-channel-text-muted)]">Urutan Provider</dt>
            <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)]">
              Gemini → Groq → OpenRouter
            </dd>
          </dl>
        </div>

        {/* Server-Controlled Policy Summary */}
        <div
          data-testid="manual-fallback-policy-summary"
          className="rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] p-2.5 text-[10px] space-y-1"
        >
          <p className="ch-font-display text-[8px] text-[var(--ch-channel-accent)]">
            KEBIJAKAN SERVER (manual_3tier)
          </p>
          <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
            <dt className="text-[var(--ch-channel-text-muted)]">Timeout / Provider</dt>
            <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
              {policy.perProviderTimeoutSeconds}s ({policy.providerCount} provider)
            </dd>

            <dt className="text-[var(--ch-channel-text-muted)]">Nominal HTTP Budget</dt>
            <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
              {policy.nominalHttpBudgetSeconds}s
            </dd>

            <dt className="text-[var(--ch-channel-text-muted)]">Lease TTL / Grace</dt>
            <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
              {policy.defaultLeaseTtlSeconds}s / {policy.gracePeriodSeconds}s
            </dd>
          </dl>
        </div>

        {/* Quota Consumption Warning */}
        <div
          data-testid="manual-fallback-quota-warning"
          className="rounded-[var(--ch-radius-xs)] border border-[var(--ch-approval-yellow)]/60 bg-[var(--ch-approval-yellow)]/14 px-2.5 py-2 text-[11px] text-[var(--ch-channel-text)] leading-relaxed"
        >
          <strong>Perhatian Kuota:</strong> Kuota percobaan (maksimal{" "}
          {policy.maxAttemptsPerJob}x per job) langsung terpakai segera setelah
          attempt di-claim oleh server, termasuk jika provider gagal, validasi
          ditolak, atau terjadi timeout.
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <label className="flex items-start gap-2 text-xs text-[var(--ch-channel-text)] cursor-pointer">
            <input
              type="checkbox"
              data-testid="manual-fallback-confirm-checkbox"
              checked={approved}
              disabled={isSubmitting}
              onChange={(e) => setApproved(e.target.checked)}
              className="mt-0.5 shrink-0 accent-[var(--ch-approval-yellow)]"
            />
            <span className="leading-relaxed">
              Saya sebagai CEO secara eksplisit menyetujui 1 percobaan Manual
              3-Tier Fallback (Gemini → Groq → OpenRouter) untuk job ini.
            </span>
          </label>

          <div className="space-y-1">
            <label
              htmlFor="manual-fallback-reason"
              className="block text-[11px] font-semibold text-[var(--ch-channel-text)]"
            >
              Alasan Persetujuan CEO (wajib, 1–500 karakter)
            </label>
            <textarea
              id="manual-fallback-reason"
              data-testid="manual-fallback-reason-input"
              rows={2}
              maxLength={500}
              disabled={isSubmitting}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Contoh: Worker lokal gagal berulang, lanjutkan via 3-Tier cloud fallback."
              className="w-full rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] px-2.5 py-2 text-xs text-[var(--ch-channel-text)] placeholder:text-[var(--ch-channel-text-muted)] focus:outline-none focus:border-[var(--ch-channel-accent)]"
            />
          </div>

          {isSubmitting ? (
            <div
              role="status"
              data-testid="manual-fallback-loading"
              className="rounded-[var(--ch-radius-xs)] border border-[var(--ch-accent-blue)]/60 bg-[var(--ch-accent-blue)]/14 px-2.5 py-2 text-[11px] text-[var(--ch-channel-text)] leading-relaxed"
            >
              Menjalankan Manual 3-Tier Fallback di server (maks ~60 detik).
              Mohon tunggu dan jangan tutup jendela ini...
            </div>
          ) : null}

          {successMessage ? (
            <div
              role="status"
              data-testid="manual-fallback-success"
              className="rounded-[var(--ch-radius-xs)] border border-[var(--ch-success-green)]/60 bg-[var(--ch-success-green)]/14 px-2.5 py-2 text-[11px] text-[var(--ch-channel-text)] leading-relaxed"
            >
              {successMessage}
            </div>
          ) : null}

          {errorMessage ? (
            <div
              role="alert"
              data-testid="manual-fallback-error"
              className="rounded-[var(--ch-radius-xs)] border border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/14 px-2.5 py-2 text-[11px] text-[var(--ch-channel-text)] leading-relaxed"
            >
              {errorMessage}
            </div>
          ) : null}

          {drainingInfo &&
          (drainingInfo.attemptStatus === "draining" ||
            drainingInfo.drainUntil) ? (
            <div
              data-testid="manual-fallback-draining-info"
              className="rounded-[var(--ch-radius-xs)] border border-[var(--ch-approval-yellow)]/65 bg-[var(--ch-approval-yellow)]/16 px-2.5 py-2 text-[11px] text-[var(--ch-channel-text)] space-y-1"
            >
              <p className="ch-font-display text-[8px] text-[var(--ch-approval-yellow)]">
                STATUS DRAINING AKTIF
              </p>
              <p className="text-[11px] leading-relaxed">
                Status terminasi provider:{" "}
                <span className="ch-font-meta">
                  {drainingInfo.providerTerminationState ?? "unconfirmed"}
                </span>
              </p>
              <p className="text-[11px]">
                Drain deadline:{" "}
                <span className="ch-font-meta">
                  {formatIsoTimestamp(drainingInfo.drainUntil)}
                </span>
              </p>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              data-testid="manual-fallback-cancel-btn"
              disabled={isSubmitting}
              onClick={onClose}
              className="ch-btn min-h-[38px] bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] text-xs font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              Batal
            </button>
            <button
              type="submit"
              data-testid="manual-fallback-submit-btn"
              disabled={!canSubmit}
              className="ch-btn min-h-[38px] bg-[var(--ch-approval-yellow)] text-[#1E1F24] text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-105"
            >
              {isSubmitting ? "Menjalankan..." : "Setujui & Jalankan"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
