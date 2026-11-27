import type { Metadata } from "next";
import { CreativeOfficePreview } from "@/components/CreativeOfficePreview";

export const metadata: Metadata = {
  title: "CurioHouse — Isolated Office Preview (Phase 1.2.1)",
  robots: { index: false, follow: false },
};

export default function OfficePreviewPage() {
  return <CreativeOfficePreview />;
}
