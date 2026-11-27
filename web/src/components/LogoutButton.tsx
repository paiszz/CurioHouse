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
      className={`pixel-btn bg-[#e0533c] text-[#fdf3dc] font-pixel cursor-pointer disabled:opacity-50 ${
        compact
          ? "min-h-[40px] px-2.5 text-[8px]"
          : "min-h-[44px] px-4 text-[10px]"
      }`}
    >
      {loading ? "..." : compact ? "KUNCI" : "KUNCI KANTOR"}
    </button>
  );
}
