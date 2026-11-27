"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function LogoutButton({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function handleLogout() {
    setLoading(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.replace("/login");
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <button
      type="button"
      disabled={loading}
      onClick={() => void handleLogout()}
      title="Kunci Kantor (Keluar Sesi CEO)"
      className={`ch-btn inline-flex items-center justify-center font-semibold border border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/12 text-[var(--ch-channel-error)] hover:bg-[var(--ch-error-red)] hover:text-[#F6F1E7] cursor-pointer disabled:opacity-50 ${
        compact
          ? "min-h-[36px] px-3 text-xs"
          : "min-h-[42px] px-4 text-sm"
      }`}
    >
      {loading ? "Mengunci..." : compact ? "Kunci" : "Kunci Kantor"}
    </button>
  );
}
