"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function LogoutButton() {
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
      className="pixel-btn min-h-[44px] px-4 bg-[#e0533c] text-[#fdf3dc] font-pixel text-[10px] cursor-pointer disabled:opacity-50"
    >
      {loading ? "KELUAR..." : "KUNCI KANTOR"}
    </button>
  );
}
