"use client";

import { useState } from "react";
import type { StudioHeavyComputeLeaseDto } from "@/lib/supabase/studio-repository";

interface ClearQuarantineModalProps {
  lease: StudioHeavyComputeLeaseDto;
  isSubmitting: boolean;
  errorMessage: string | null;
  onConfirm: (payload: {
    expectedQuarantineId: string;
    expectedEpoch: number;
    reason: string;
    confirmedProcessesStopped: boolean;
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

export function ClearQuarantineModal({
  lease,
  isSubmitting,
  errorMessage,
  onConfirm,
  onClose,
}: ClearQuarantineModalProps) {
  const [confirmedStopped, setConfirmedStopped] = useState(false);
  const [reason, setReason] = useState("");

  const trimmedReason = reason.trim();
  const canSubmit =
    Boolean(lease.quarantineId) &&
    lease.quarantineEpoch > 0 &&
    confirmedStopped &&
    trimmedReason.length > 0 &&
    trimmedReason.length <= 500 &&
    !isSubmitting;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit || !lease.quarantineId) return;
    onConfirm({
      expectedQuarantineId: lease.quarantineId,
      expectedEpoch: lease.quarantineEpoch,
      reason: trimmedReason,
      confirmedProcessesStopped: true,
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="clear-quarantine-modal-title"
      data-testid="clear-quarantine-modal"
      className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) onClose();
      }}
    >
      <div className="ch-surface bg-[var(--ch-channel-surface)] text-[var(--ch-channel-text)] border border-[var(--ch-error-red)]/60 shadow-[var(--ch-shadow-panel)] rounded-[var(--ch-radius-md)] w-full max-w-md p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--ch-channel-border)]">
          <span
            id="clear-quarantine-modal-title"
            className="ch-font-display text-[10px] text-[var(--ch-error-red)]"
          >
            KONFIRMASI CLEAR QUARANTINE
          </span>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Tutup modal clear quarantine"
            className="ch-btn px-2 py-1 text-xs font-semibold text-[var(--ch-channel-text-muted)] hover:text-[var(--ch-channel-text)] cursor-pointer disabled:opacity-45"
          >
            ✕
          </button>
        </div>

        <div className="rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] p-2.5 text-[11px] space-y-1">
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
            <dt className="text-[var(--ch-channel-text-muted)]">Quarantine ID</dt>
            <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)] break-all">
              {lease.quarantineId ?? "—"}
            </dd>

            <dt className="text-[var(--ch-channel-text-muted)]">Epoch</dt>
            <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)]">
              #{lease.quarantineEpoch}
            </dd>

            <dt className="text-[var(--ch-channel-text-muted)]">Fencing Token</dt>
            <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)]">
              #{lease.fencingToken}
            </dd>

            <dt className="text-[var(--ch-channel-text-muted)]">Waktu</dt>
            <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)]">
              {formatIsoTimestamp(lease.quarantinedAt)}
            </dd>
          </dl>
          <p className="text-[var(--ch-channel-text)] pt-1 leading-relaxed break-words">
            <span className="text-[var(--ch-channel-text-muted)]">Alasan quarantine: </span>
            {lease.quarantineReason ?? "—"}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <label className="flex items-start gap-2 text-xs text-[var(--ch-channel-text)] cursor-pointer">
            <input
              type="checkbox"
              data-testid="clear-quarantine-confirm-checkbox"
              checked={confirmedStopped}
              disabled={isSubmitting}
              onChange={(e) => setConfirmedStopped(e.target.checked)}
              className="mt-0.5 shrink-0 accent-[var(--ch-error-red)]"
            />
            <span className="leading-relaxed">
              Saya sebagai CEO mengonfirmasi seluruh proses heavy compute lokal
              (Antigravity CLI / Remotion / FFmpeg) telah benar-benar berhenti.
            </span>
          </label>

          <div className="space-y-1">
            <label
              htmlFor="clear-quarantine-reason"
              className="block text-[11px] font-semibold text-[var(--ch-channel-text)]"
            >
              Catatan Audit CEO (wajib, 1–500 karakter)
            </label>
            <textarea
              id="clear-quarantine-reason"
              data-testid="clear-quarantine-reason-input"
              rows={2}
              maxLength={500}
              disabled={isSubmitting}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Contoh: Proses lokal diperiksa bersih di Task Manager, siap lanjut."
              className="w-full rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] px-2.5 py-2 text-xs text-[var(--ch-channel-text)] placeholder:text-[var(--ch-channel-text-muted)] focus:outline-none focus:border-[var(--ch-channel-accent)]"
            />
          </div>

          {errorMessage ? (
            <div
              role="alert"
              data-testid="clear-quarantine-error"
              className="rounded-[var(--ch-radius-xs)] border border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/14 px-2.5 py-2 text-[11px] text-[var(--ch-channel-text)] leading-relaxed"
            >
              {errorMessage}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="ch-btn min-h-[38px] bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] text-xs font-semibold cursor-pointer disabled:opacity-45"
            >
              Batal
            </button>
            <button
              type="submit"
              data-testid="clear-quarantine-submit-btn"
              disabled={!canSubmit}
              className="ch-btn min-h-[38px] bg-[var(--ch-error-red)] text-[#F6F1E7] text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-105"
            >
              {isSubmitting ? "Membersihkan..." : "Clear Quarantine"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
