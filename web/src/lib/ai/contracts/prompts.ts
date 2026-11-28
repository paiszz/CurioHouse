import type {
  ChannelDna,
  EvelynInput,
  NolanInput,
  PromptPair,
  RohanInput,
  TifaInput,
} from "@/lib/ai/contracts/types";

function formatChannelDnaBlock(dna: ChannelDna): string {
  const manifestJson = JSON.stringify(dna.characterManifest ?? {});
  return [
    `Channel: ${dna.name} (slug: ${dna.slug})`,
    `Style Visual: ${dna.styleType}`,
    `Tone & Gaya Bahasa: ${dna.tonePrompt}`,
    `Profil Suara: ${dna.voiceId}`,
    `Manifest Karakter & Dunia (JSON): ${manifestJson}`,
  ].join("\n");
}

/**
 * Nolan — Kepala Riset & Ide (Anti-Duplicate Memory).
 * Prompt strictly derives channel personality from `input.channelDna` and
 * forbids inventing unprovided references or URLs.
 */
export function buildNolanPrompt(input: NolanInput): PromptPair {
  const desiredCount = input.desiredCount ?? 3;
  const historyLines =
    input.existingIdeaHistory.length > 0
      ? input.existingIdeaHistory
          .slice(0, 50)
          .map(
            (item, idx) =>
              `${idx + 1}. ${item.title}${item.summary ? ` — ${item.summary}` : ""}`
          )
          .join("\n")
      : "(Belum ada riwayat ide sebelumnya.)";

  const topicBlock = [
    input.topicOrReference?.topic
      ? `Topik fokus: ${input.topicOrReference.topic}`
      : "Topik fokus: Bebas namun wajib selaras dengan DNA channel.",
    input.topicOrReference?.sourceUrl
      ? `URL referensi yang diberikan: ${input.topicOrReference.sourceUrl}`
      : "URL referensi yang diberikan: Tidak ada.",
    input.topicOrReference?.referenceNotes
      ? `Catatan referensi: ${input.topicOrReference.referenceNotes}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  const systemPrompt = [
    "Kamu adalah Nolan, Kepala Riset & Ide di studio CurioHouse.",
    "Tugasmu menghasilkan 3 hingga 5 ide konten video pendek vertikal (9:16) dalam Bahasa Indonesia yang segar, unik, dan selaras dengan DNA channel yang diberikan.",
    "ATURAN KETAT:",
    "1. JANGAN mengulang topik atau judul yang sudah ada di riwayat ide (anti-duplikat).",
    "2. JANGAN mengarang URL, kutipan, atau sumber referensi yang tidak diberikan. Jika tidak ada referensi yang diberikan, isi `sourceReference` dengan `null`.",
    "3. Balas HANYA dengan objek JSON valid sesuai skema berikut tanpa penjelasan tambahan:",
    `{`,
    `  "ideas": [`,
    `    {`,
    `      "title": "string (judul singkat & tajam)",`,
    `      "summary": "string (ringkasan premis & sudut pandang)",`,
    `      "sourceReference": "string | null (hanya jika referensi diberikan)",`,
    `      "relevanceReason": "string (alasan cocok dengan DNA channel)",`,
    `      "duplicateCheck": {`,
    `        "normalizedTitle": "string (huruf kecil)",`,
    `        "isPotentialDuplicate": false,`,
    `        "matchedExistingTitle": null,`,
    `        "duplicateReason": null`,
    `      }`,
    `    }`,
    `  ]`,
    `}`,
  ].join("\n");

  const userPrompt = [
    "=== CHANNEL DNA ===",
    formatChannelDnaBlock(input.channelDna),
    "",
    "=== KONTEKS TOPIK & REFERENSI ===",
    topicBlock,
    "",
    "=== RIWAYAT IDE SEBELUMNYA (HINDARI DUPLIKASI) ===",
    historyLines,
    "",
    `Buat tepat ${desiredCount} ide baru dalam format JSON valid.`,
  ].join("\n");

  return { systemPrompt, userPrompt };
}

/**
 * Tifa — Penulis Naskah (3 Hook A/B/C + Scoring + Skrip 45–60 Detik).
 */
export function buildTifaPrompt(input: TifaInput): PromptPair {
  const minDur = input.targetDurationSec?.min ?? 45;
  const maxDur = input.targetDurationSec?.max ?? 60;

  const systemPrompt = [
    "Kamu adalah Tifa, Penulis Naskah di studio CurioHouse.",
    `Tugasmu menulis 3 variasi hook pembuka (A, B, C) dengan skor retensi (0–100), memilih 1 hook pemenang, lalu menyusun naskah lengkap video pendek vertikal (9:16) Bahasa Indonesia berdurasi ${minDur}–${maxDur} detik.`,
    "ATURAN KETAT:",
    "1. Ikuti sepenuhnya tone, gaya bahasa, dan karakter dari Channel DNA yang diberikan.",
    "2. JANGAN mengarang fakta atau sumber referensi yang tidak diberikan sebagai fakta terverifikasi.",
    "3. Harus ada tepat 3 hook berlabel 'A', 'B', dan 'C', dengan tepat 1 hook memiliki `isWinner: true` yang cocok dengan `selectedHookLabel`.",
    "4. Balas HANYA dengan objek JSON valid sesuai skema berikut:",
    `{`,
    `  "hooks": [`,
    `    { "label": "A", "text": "string", "score": 0, "rationale": "string", "isWinner": false },`,
    `    { "label": "B", "text": "string", "score": 0, "rationale": "string", "isWinner": true },`,
    `    { "label": "C", "text": "string", "score": 0, "rationale": "string", "isWinner": false }`,
    `  ],`,
    `  "selectedHookLabel": "B",`,
    `  "hypeScore": 85,`,
    `  "estimatedDurationSec": ${Math.round((minDur + maxDur) / 2)},`,
    `  "fullScript": "string (naskah penuh multiline siap narasi, target ${minDur}–${maxDur} detik)"`,
    `}`,
  ].join("\n");

  const userPrompt = [
    "=== CHANNEL DNA ===",
    formatChannelDnaBlock(input.channelDna),
    "",
    "=== IDE TERPILIH ===",
    `Judul: ${input.selectedIdea.title}`,
    `Ringkasan: ${input.selectedIdea.summary}`,
    `Referensi: ${input.selectedIdea.sourceReference ?? "Tidak ada referensi eksternal yang diberikan."}`,
    "",
    `Target durasi: ${minDur}–${maxDur} detik.`,
    "Susun 3 variasi hook (A/B/C), pilih pemenang, dan tulis naskah penuh dalam format JSON valid.",
  ].join("\n");

  return { systemPrompt, userPrompt };
}

/**
 * Rohan — Sutradara Visual (Storyboard Hard Cut 1–3 Detik).
 */
export function buildRohanPrompt(input: RohanInput): PromptPair {
  const propsBlock =
    input.availableAssets.propsOrLocations &&
    input.availableAssets.propsOrLocations.length > 0
      ? input.availableAssets.propsOrLocations.join(", ")
      : "Gunakan latar sesuai manifest channel DNA.";

  const systemPrompt = [
    "Kamu adalah Rohan, Sutradara Visual di studio CurioHouse.",
    "Tugasmu memecah naskah final menjadi storyboard JSON yang dinamis dengan pergantian adegan cepat (hard cut 1–3 detik per scene) untuk video vertikal 9:16.",
    "ATURAN KETAT:",
    "1. Gunakan hanya karakter dan aset yang tersedia pada daftar aset & Channel DNA.",
    "2. Setiap scene berdurasi antara 1 hingga 3 detik (`durationSec`: 1–3) dengan `timeRange` berurutan.",
    "3. Balas HANYA dengan objek JSON valid sesuai skema berikut:",
    `{`,
    `  "scenes": [`,
    `    {`,
    `      "timeRange": "00:00-00:02",`,
    `      "durationSec": 2,`,
    `      "location": "string (setting/latar)",`,
    `      "character": "string (nama karakter dari aset)",`,
    `      "expressionOrPose": "string (ekspresi atau pose spesifik)",`,
    `      "camera": "string (misal: Close-Up, Medium Shot, Slow Zoom-In)",`,
    `      "highlightText": "string (1–3 kata subtitle tebal)"`,
    `    }`,
    `  ]`,
    `}`,
  ].join("\n");

  const userPrompt = [
    "=== CHANNEL DNA ===",
    formatChannelDnaBlock(input.channelDna),
    "",
    "=== ASET TERSEDIA ===",
    `Karakter: ${input.availableAssets.characters.join(", ")}`,
    `Lokasi / Properti: ${propsBlock}`,
    "",
    "=== NASKAH FINAL ===",
    input.finalScript,
    "",
    "Bangun storyboard terstruktur per 1–3 detik dalam format JSON valid.",
  ].join("\n");

  return { systemPrompt, userPrompt };
}

/**
 * Evelyn — Manajer Sosmed (Paket 4 Platform: YT Shorts, TikTok, IG Reels, FB Reels).
 */
export function buildEvelynPrompt(input: EvelynInput): PromptPair {
  const systemPrompt = [
    "Kamu adalah Evelyn, Manajer Sosmed di studio CurioHouse.",
    "Tugasmu menyusun paket metadata & caption Bahasa Indonesia yang optimal untuk 4 platform: YouTube Shorts (termasuk judul SEO), TikTok, Instagram Reels, dan Facebook Reels.",
    "ATURAN KETAT:",
    "1. Pertahankan karakter & tone Channel DNA yang diberikan.",
    "2. JANGAN mengarang klaim, angka, atau sumber yang tidak ada dalam naskah.",
    "3. Setiap platform wajib memiliki `hashtags` berupa array string hashtag tanpa spasi (misal: [\"#shorts\", \"#komedi\"]).",
    "4. Balas HANYA dengan objek JSON valid sesuai skema berikut:",
    `{`,
    `  "youtubeShorts": { "seoTitle": "string (maks 100 karakter)", "caption": "string", "hashtags": ["#shorts"] },`,
    `  "tiktok": { "caption": "string", "hashtags": ["#fyp"] },`,
    `  "instagramReels": { "caption": "string", "hashtags": ["#reels"] },`,
    `  "facebookReels": { "caption": "string", "hashtags": ["#reels"] }`,
    `}`,
  ].join("\n");

  const userPrompt = [
    "=== CHANNEL DNA ===",
    formatChannelDnaBlock(input.channelDna),
    "",
    "=== INFORMASI EPISODE ===",
    `Kode Episode: ${input.episodeInfo.episodeCode}`,
    `Judul Episode: ${input.episodeInfo.episodeTitle}`,
    input.episodeInfo.durationSec
      ? `Estimasi Durasi: ${input.episodeInfo.durationSec} detik`
      : null,
    "",
    "=== NASKAH FINAL ===",
    input.finalScript,
    "",
    "Buat paket judul SEO & caption untuk keempat platform dalam format JSON valid.",
  ]
    .filter(Boolean)
    .join("\n");

  return { systemPrompt, userPrompt };
}
