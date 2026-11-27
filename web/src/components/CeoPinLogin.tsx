"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

const MIN_PIN_LENGTH = 4;
const MAX_PIN_LENGTH = 8;

const KEYPAD_KEYS = [
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "CLR",
  "0",
  "DEL",
] as const;

export function CeoPinLogin() {
  const router = useRouter();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const appendDigit = useCallback((digit: string) => {
    setError(null);
    setPin((prev) => (prev.length < MAX_PIN_LENGTH ? prev + digit : prev));
  }, []);

  const deleteDigit = useCallback(() => {
    setError(null);
    setPin((prev) => prev.slice(0, -1));
  }, []);

  const clearPin = useCallback(() => {
    setError(null);
    setPin("");
  }, []);

  const submitPin = useCallback(async () => {
    if (isSubmitting) return;
    if (pin.length < MIN_PIN_LENGTH) {
      setError(`Masukkan minimal ${MIN_PIN_LENGTH} digit PIN CEO.`);
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };

      if (!response.ok || !data.ok) {
        setError(data.error || "PIN CEO salah.");
        setPin("");
        return;
      }

      router.replace("/");
      router.refresh();
    } catch {
      setError("Gagal menghubungi kantor CurioHouse. Coba lagi.");
    } finally {
      setIsSubmitting(false);
    }
  }, [isSubmitting, pin, router]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isSubmitting) return;
      if (/^[0-9]$/.test(event.key)) {
        event.preventDefault();
        appendDigit(event.key);
      } else if (event.key === "Backspace") {
        event.preventDefault();
        deleteDigit();
      } else if (event.key === "Escape") {
        event.preventDefault();
        clearPin();
      } else if (event.key === "Enter") {
        event.preventDefault();
        void submitPin();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [appendDigit, clearPin, deleteDigit, isSubmitting, submitPin]);

  const slotCount = Math.max(6, pin.length);

  return (
    <section
      aria-label="Gerbang Login PIN CEO CurioHouse"
      className="w-full max-w-[400px] bg-[var(--ch-wall-ivory)] text-[var(--ch-text-primary)] border border-[var(--ch-border-subtle)] rounded-[var(--ch-radius-lg)] shadow-[var(--ch-shadow-ambient)] p-5 sm:p-6"
    >
      {/* Studio Brand Header */}
      <div className="bg-[var(--ch-bg-charcoal)] border border-[var(--ch-border-strong)] rounded-[var(--ch-radius-md)] px-3.5 py-3 mb-5 flex items-center gap-3 text-[#F6F1E7]">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 16 16"
          width="38"
          height="38"
          shapeRendering="crispEdges"
          className="pixel-art shrink-0 rounded-[var(--ch-radius-xs)] border border-[var(--ch-neutral-dark)] bg-[#262830]"
          aria-hidden="true"
        >
          <rect width="16" height="16" fill="#1E1F24" />
          <rect x="2" y="4" width="12" height="2" fill="#4E7EA8" />
          <rect x="4" y="3" width="8" height="1" fill="#6496C2" />
          <rect x="3" y="6" width="10" height="7" fill="#F6F1E7" />
          <rect x="5" y="8" width="2" height="2" fill="#4E7EA8" />
          <rect x="9" y="8" width="2" height="2" fill="#4E7EA8" />
          <rect x="7" y="10" width="2" height="3" fill="#C29B70" />
          <rect x="7" y="4" width="2" height="1" fill="#E6B84C" />
        </svg>
        <div className="min-w-0">
          <p className="ch-font-display text-[11px] text-[var(--ch-approval-yellow)]">
            CURIOHOUSE
          </p>
          <p className="text-xs text-[#B8BDC7] mt-0.5 truncate">
            Modern Isometric Creative Office
          </p>
        </div>
      </div>

      {/* Heading & Prompt */}
      <div className="text-center mb-4">
        <h1 className="text-base font-bold text-[var(--ch-text-primary)]">
          Masukkan PIN CEO
        </h1>
        <p className="text-xs text-[var(--ch-text-secondary)] mt-1 leading-relaxed">
          Akses khusus pemilik untuk membuka studio &amp; 6 karyawan AI.
        </p>
      </div>

      {/* PIN Indicator Display */}
      <div
        className="bg-[var(--ch-bg-charcoal)] border border-[var(--ch-border-strong)] rounded-[var(--ch-radius-md)] px-3 py-3.5 mb-4 flex items-center justify-center gap-2.5"
        role="status"
        aria-label={`PIN terisi ${pin.length} digit`}
      >
        {Array.from({ length: slotCount }).map((_, idx) => {
          const filled = idx < pin.length;
          return (
            <span
              key={idx}
              className={`w-6 h-6 rounded-[var(--ch-radius-xs)] border flex items-center justify-center transition-colors ${
                filled
                  ? "bg-[var(--ch-approval-yellow)] border-[#F6F1E7]"
                  : "bg-[#262830] border-[#4A4F57]"
              }`}
            >
              {filled ? (
                <span className="w-2 h-2 rounded-[1px] bg-[#1E1F24] block" />
              ) : null}
            </span>
          );
        })}
      </div>

      {/* Error Message */}
      {error ? (
        <div
          role="alert"
          className="mb-4 rounded-[var(--ch-radius-sm)] bg-[var(--ch-error-bg)] border border-[var(--ch-error-red)]/60 px-3 py-2 text-xs font-semibold text-[#8E2F29] text-center"
        >
          {error}
        </div>
      ) : null}

      {/* Modern Tactile 3x4 Keypad */}
      <div className="grid grid-cols-3 gap-2 mb-4">
        {KEYPAD_KEYS.map((key) => {
          const isClear = key === "CLR";
          const isDelete = key === "DEL";
          const label = isDelete ? "⌫" : key;

          return (
            <button
              key={key}
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                if (isClear) clearPin();
                else if (isDelete) deleteDigit();
                else appendDigit(key);
              }}
              aria-label={
                isClear
                  ? "Hapus semua PIN"
                  : isDelete
                    ? "Hapus satu digit"
                    : `Angka ${key}`
              }
              className={`ch-btn min-h-[50px] flex items-center justify-center font-semibold border select-none cursor-pointer disabled:opacity-50 ${
                isClear
                  ? "bg-[var(--ch-error-bg)] text-[#8E2F29] border-[var(--ch-error-red)]/40 hover:bg-[var(--ch-error-red)]/18 text-xs"
                  : isDelete
                    ? "bg-[var(--ch-wall-ivory-shaded)] text-[var(--ch-text-primary)] border-[var(--ch-border-subtle)] hover:border-[var(--ch-neutral-muted)] text-base"
                    : "bg-[#FFFDFA] text-[var(--ch-text-primary)] border-[var(--ch-border-subtle)] hover:border-[var(--ch-accent-blue)] hover:bg-white ch-font-meta text-base shadow-[var(--ch-shadow-card)]"
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Primary Submit Button */}
      <button
        type="button"
        disabled={isSubmitting || pin.length < MIN_PIN_LENGTH}
        onClick={() => void submitPin()}
        className="ch-btn w-full min-h-[46px] bg-[var(--ch-accent-blue)] hover:bg-[var(--ch-accent-blue-hover)] text-[#F6F1E7] text-sm font-bold tracking-wide cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
      >
        {isSubmitting ? "Memeriksa PIN..." : "Buka Kantor"}
      </button>

      {/* Studio Footer */}
      <div className="mt-4 pt-3 border-t border-[var(--ch-border-subtle)] flex items-center justify-between text-xs text-[var(--ch-text-secondary)]">
        <span className="font-medium">Distriklol · LunaVault</span>
        <span className="ch-font-meta text-[10px] font-semibold bg-[var(--ch-wall-ivory-shaded)] border border-[var(--ch-border-subtle)] rounded-[var(--ch-radius-xs)] px-2 py-0.5 text-[var(--ch-text-primary)]">
          CEO GATE
        </span>
      </div>
    </section>
  );
}
