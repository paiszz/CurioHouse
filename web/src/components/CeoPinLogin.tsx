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
    <div className="w-full max-w-[390px] pixel-panel p-5 sm:p-6">
      {/* Studio Header Bar */}
      <div className="pixel-panel-dark px-3 py-3 mb-5 flex items-center gap-3 text-[#fdf3dc]">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 16 16"
          width="40"
          height="40"
          shapeRendering="crispEdges"
          className="pixel-art shrink-0 border-2 border-[#f5e6c8] bg-[#2b211a]"
          aria-hidden="true"
        >
          <rect width="16" height="16" fill="#2b211a" />
          <rect x="2" y="4" width="12" height="2" fill="#e0533c" />
          <rect x="4" y="3" width="8" height="1" fill="#f27457" />
          <rect x="3" y="6" width="10" height="7" fill="#fdf3dc" />
          <rect x="5" y="8" width="2" height="2" fill="#3da5d9" />
          <rect x="9" y="8" width="2" height="2" fill="#3da5d9" />
          <rect x="7" y="10" width="2" height="3" fill="#c98a3a" />
          <rect x="7" y="4" width="2" height="1" fill="#f7c948" />
        </svg>
        <div className="min-w-0">
          <p className="font-pixel text-[11px] tracking-wider text-[#f7c948] leading-snug">
            CURIOHOUSE
          </p>
          <p className="text-xs text-[#f5e6c8]/90 mt-0.5 truncate">
            Gerbang Akses CEO · Studio AI
          </p>
        </div>
      </div>

      {/* Prompt */}
      <div className="text-center mb-4">
        <h1 className="font-pixel text-[12px] text-[#2b211a] leading-relaxed">
          MASUKKAN PIN CEO
        </h1>
        <p className="text-xs text-[#5b4636] mt-1">
          Akses khusus pemilik untuk membuka kantor &amp; 6 karyawan AI.
        </p>
      </div>

      {/* PIN Slots Display */}
      <div
        className="bg-[#2b211a] border-[3px] border-[#2b211a] px-3 py-3.5 mb-4 flex items-center justify-center gap-2.5"
        role="status"
        aria-label={`PIN terisi ${pin.length} digit`}
      >
        {Array.from({ length: slotCount }).map((_, idx) => {
          const filled = idx < pin.length;
          return (
            <span
              key={idx}
              className={`w-6 h-6 border-2 flex items-center justify-center transition-colors ${
                filled
                  ? "bg-[#f7c948] border-[#fdf3dc]"
                  : "bg-[#3d2f24] border-[#6b5342]"
              }`}
            >
              {filled ? (
                <span className="w-2.5 h-2.5 bg-[#2b211a] block" />
              ) : null}
            </span>
          );
        })}
      </div>

      {/* Error Message */}
      {error ? (
        <div
          role="alert"
          className="mb-4 bg-[#fce4df] border-2 border-[#b92d1b] px-3 py-2 text-xs font-semibold text-[#8c1f12] text-center"
        >
          {error}
        </div>
      ) : null}

      {/* Retro 3x4 Keypad */}
      <div className="grid grid-cols-3 gap-2.5 mb-4">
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
              className={`pixel-btn min-h-[52px] flex items-center justify-center font-pixel text-sm select-none cursor-pointer disabled:opacity-50 ${
                isClear
                  ? "bg-[#f2c6b8] text-[#7a1e12] text-[10px]"
                  : isDelete
                    ? "bg-[#e8d5b5] text-[#2b211a] text-base"
                    : "bg-[#fffaf0] text-[#2b211a]"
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
        className="pixel-btn w-full min-h-[50px] bg-[#3fa35b] text-[#fdf3dc] font-pixel text-[11px] tracking-wide cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {isSubmitting ? "MEMERIKSA..." : "BUKA KANTOR ▶"}
      </button>

      {/* Studio Footer */}
      <div className="mt-4 pt-3 border-t-2 border-dashed border-[#c7b08e] flex items-center justify-between text-[11px] text-[#5b4636]">
        <span className="font-semibold">Distriklol · LunaVault</span>
        <span className="font-mono text-[10px] bg-[#f5e6c8] border border-[#2b211a] px-1.5 py-0.5">
          CEO GATE
        </span>
      </div>
    </div>
  );
}
