# CurioHouse — Technical Blueprint & Architecture

> **Domain:** `https://curiohouse.ridwanfaiz.web.id`  
> **Repo GitHub:** `CurioHouse`  
> **Prinsip Pengembangan:** Bertahap per milestone kecil, *free-tier first*, **commit manual oleh pemilik repo** (AI memberikan arahan perintah `git add/commit/push` di tiap akhir langkah).

---

## 1. Tech Stack Final

| Lapisan | Teknologi | Fungsi di CurioHouse | Tahap |
| :--- | :--- | :--- | :--- |
| **Web & PWA** | **Next.js (App Router) + React + TypeScript** | Antarmuka HP (PWA) & Desktop (*Command Center*) + API backend teks | Fase 1 |
| **Styling & Visual** | **Tailwind CSS + HTML5 Canvas / Pixel Sprites** | Kantor isometrik pixel-art ala Kairosoft & HUD retro | Fase 1 |
| **PWA** | `manifest.json` + Service Worker | Install ke *Home Screen* HP (full-screen, HTTPS via Vercel) | Fase 1 |
| **Database & Realtime** | **Supabase (PostgreSQL + Realtime + Storage)** | Data channel, episode, anti-duplikat, status karyawan *live*, file MP4 sementara | Fase 1 |
| **Otak AI (3-Tier Fallback)** | **Gemini API → Groq API → OpenRouter API** | Riset (Nolan), Naskah & Scoring (Tifa), Storyboard (Rohan), Caption (Evelyn) | Fase 1 |
| **Riset Video/Transkrip** | **`yt-dlp`** (Python CLI di Worker lokal) | Tarik judul/transkrip link YouTube/TikTok untuk bahan riset Nolan | Fase 1 |
| **Audio & Subtitle** | **`Edge-TTS`** (Python) + **`FFmpeg`** | Suara Indonesia natural + *word-level timestamps* otomatis + mixing SFX/BGM (Marika) | Fase 2 |
| **Render Video** | **`Remotion`** + **`Three.js` (`@remotion/three`)** + **`FFmpeg`** | Render MP4 `9:16` untuk `Distriklol` (Hybrid 2.5D) & `LunaVault` (Documentary Collage) (Ekko) | Fase 2 |
| **Auto-Upload Sosmed** | **n8n** + YouTube / Meta (IG & FB) / TikTok API | Penjadwalan & publikasi otomatis multi-platform (Evelyn) | Fase 3 |
| **Upgrade VPS / Pro** | **VPS Linux**, **`9Router`**, **`Whisper`** | Render 24/7 tanpa laptop nyala, gateway LLM lokal, & subtitle untuk suara asli/clone | Fase 4 |

---

## 2. Arsitektur Sistem (HP ↔ Cloud ↔ Worker Laptop)

```text
[ HP (PWA) / Desktop Browser ]  ──►  https://curiohouse.ridwanfaiz.web.id (Vercel)
               │                                      │
               │ (Supabase Realtime)                  │ (API Routes + 3-Tier LLM Fallback)
               ▼                                      ▼
       [ Supabase Cloud ]  ◄────────────────►  [ Nolan / Tifa / Rohan / Evelyn ]
       (Postgres + Storage)                     (Gemini → Groq → OpenRouter)
               ▲
               │ (Polling / Realtime Job Queue saat laptop menyala)
               ▼
   [ Laptop Worker Lokal ]
   ├── Nolan Research Tool : yt-dlp (tarik transkrip URL)
   ├── Marika Audio Engine : Edge-TTS (MP3 + word timestamps) + FFmpeg (SFX/BGM)
   └── Ekko Render Engine  : Remotion + Three.js (MP4 9:16) → Upload ke Supabase Storage
```

### Kenapa Dipisah antara Vercel & Worker Lokal?
* **Vercel (Gratis, Online 24 Jam):** Menjalankan tampilan kantor PWA dan semua agen berbasis teks (**Nolan, Tifa, Rohan, Evelyn**) kapan saja dari HP, bahkan saat laptop mati.
* **Worker Lokal (Gratis di Laptop):** Menjalankan proses berat/CLI (**`yt-dlp`**, **`Edge-TTS`**, **`Remotion`**, **`FFmpeg`**) yang tidak bisa berjalan di batas waktu *serverless* Vercel. Nanti saat pindah ke VPS 24/7, folder `worker/` cukup dipindah ke VPS tanpa mengubah web PWA.

---

## 3. Sistem 3-Tier AI Auto-Fallback

Semua panggilan AI di `web/src/lib/ai/router.ts` dibungkus dalam satu fungsi terpusat agar tahan terhadap *rate limit* (`429`) maupun *downtime*:

1. **Tier 1 (Utama):** `GEMINI_API_KEY` (Google AI Studio — cepat, dukungan Bahasa Indonesia sangat kuat, mendukung *Structured JSON Output*).
2. **Tier 2 (Cadangan 1):** `GROQ_API_KEY` (Groq — latensi sangat rendah untuk teks/JSON).
3. **Tier 3 (Cadangan 2):** `OPENROUTER_API_KEY` (OpenRouter — akses ke berbagai model gratis/cadangan).

*Catatan: Semua API key hanya dibaca di sisi **server** (Next.js API Routes / Worker), tidak pernah dikirim ke browser.*

---

## 4. Kontrak Skill 6 Karyawan AI

| Karyawan | Skill / Modul | Input Utama | Output Terstruktur |
| :--- | :--- | :--- | :--- |
| **Nolan** | `check_duplicate_memory`, `fetch_yt_dlp_transcript`, `generate_ideas` | Channel DNA (`Distriklol`/`LunaVault`), topik/URL opsional | 3–5 ide baru (JSON) yang belum ada di `ideas_ledger` |
| **Tifa** | `apply_channel_dna`, `write_3_hooks`, `score_and_select` | Ide terpilih + Channel DNA | `hook_a`, `hook_b`, `hook_c`, skor masing-masing, pemenang, & skrip penuh 45–60 detik |
| **Rohan** | `build_storyboard_json` | Skrip final Tifa + daftar aset karakter | Array `scenes[]` per 1–3 detik (lokasi 3D/kolase, karakter, ekspresi/pose, kamera, teks highlight) |
| **Marika** | `generate_edge_tts`, `mix_audio_ffmpeg` | Teks narasi + profil suara channel | File `voiceover.mp3` + `timestamps.json` (per kata) + `final_audio.mp3` |
| **Ekko** | `render_remotion_mp4`, `upload_preview` | `scenes[]` + `final_audio.mp3` + `timestamps.json` | File `episode.mp4` (1080×1920) di-upload ke Supabase Storage |
| **Evelyn** | `format_4_platforms`, *(Fase 3: `trigger_n8n`)* | Skrip + metadata episode | Paket judul SEO YT Shorts, caption TikTok, IG Reels, FB Reels + hashtag |

---

## 5. Rancangan Skema Database (Supabase PostgreSQL)

1. **`channels`**: Profil `Distriklol` & `LunaVault` (`slug`, `name`, `style_type`, `tone_prompt`, `voice_id`, `character_manifest_json`).
2. **`ideas_ledger`**: Memori anti-duplikat (`id`, `channel_id`, `title`, `summary`, `source_url`, `status`, `created_at`).
3. **`episodes`**: Data utama setiap episode (`id`, `channel_id`, `episode_number`, `status`, `hooks_json`, `selected_script`, `storyboard_json`, `captions_json`, `audio_url`, `video_url`, `hook_score`, `hype_score`, `error_count`).
4. **`agent_states`**: Status *real-time* 6 karyawan untuk animasi kantor Kairosoft (`agent_id`, `name`, `state`: `idle | working | on_fire | waiting_approval | error`, `bubble_text`, `current_episode_id`, `updated_at`).
5. **`worker_jobs`**: Antrean tugas untuk laptop worker (`id`, `episode_id`, `job_type`: `yt_dlp | audio | render`, `payload_json`, `status`, `logs`, `created_at`).

---

## 6. Struktur Folder Proyek (Monorepo)

```text
CurioHouse/
├── docs/
│   ├── PRD.md            # Dokumen konsep produk, karakter, HUD, & roadmap
│   └── BLUEPRINT.md      # Dokumen arsitektur teknis ini
├── web/                  # Next.js App Router + PWA (deploy ke Vercel)
│   ├── public/           # manifest.json, ikon PWA, spritesheet kantor pixel-art
│   └── src/
│       ├── app/          # Halaman login PIN, kantor Kairosoft, API Routes
│       ├── components/   # Canvas kantor, Top/Bottom HUD, Command Center panel
│       └── lib/          # Supabase client, 3-Tier AI router, prompt karyawan
├── video/                # Proyek Remotion (Fase 2)
│   └── src/
│       ├── distriklol/   # Template Hybrid 2.5D (Three.js + 2D cutout Kiko/Bara/Pak Kumis)
│       └── lunavault/    # Template Documentary Collage (Sang Arsiparis + red string + REDACTED)
├── worker/               # Worker lokal laptop (yt-dlp, Edge-TTS, FFmpeg, Remotion CLI)
└── assets/               # Gudang aset PNG karakter, properti, & SFX bebas hak cipta
```

---

## 7. Keamanan & Audit (`security-audit`) & Standar Desain (`impeccable`)

### Checklist Keamanan Wajib
* **Autentikasi CEO:** Middleware proteksi halaman & seluruh endpoint `/api/*` dengan PIN/Auth CEO (cookie `HttpOnly`, `Secure`, `SameSite=Lax`).
* **Rahasia `.env`:** File `.env.local` wajib masuk `.gitignore`. Hanya `.env.example` (kosong) yang boleh masuk GitHub.
* **Supabase RLS:** Aktifkan *Row Level Security* pada semua tabel; operasi tulis dari server memakai `SUPABASE_SERVICE_ROLE_KEY` hanya di sisi server.
* **Anti *Command Injection* (`yt-dlp` & `FFmpeg`):**
  * URL yang dikirim ke `yt-dlp` wajib divalidasi dengan *allowlist* domain (`youtube.com`, `youtu.be`, `tiktok.com`, `instagram.com`) dan dijalankan dengan `execFile` / `spawn` (argumen array, **bukan** shell string concatenation).
* **Rate Limiting:** Batasi jumlah klik *generate* per menit agar kuota 3 API key tidak terkuras.

### Aturan Desain (`impeccable` + Kunci Estetika Kairosoft)
* Gunakan prinsip kerapian *spacing*, hierarki informasi, dan keterbacaan responsif untuk Desktop *Command Center* & form.
* **Kunci Estetika:** Area kantor, avatar karyawan, ikon metrik, dan HUD utama **wajib** mempertahankan gaya *pixel-art* retro Kairosoft (`image-rendering: pixelated`, bingkai retro, warna tajam), tidak boleh dilebur menjadi tampilan kartu SaaS minimalis generik.

---

## 8. Deployment & Custom Subdomain
1. Hubungkan repo GitHub **`CurioHouse`** ke **Vercel** (set *Root Directory* ke `web`).
2. Masukkan Environment Variables di Vercel:
   * `CEO_PIN_HASH` (atau Auth secret)
   * `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   * `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`
3. Di menu **Domains** Vercel, tambahkan `curiohouse.ridwanfaiz.web.id`.
4. Di pengaturan DNS domain `ridwanfaiz.web.id`, tambahkan 1 record:
   * **Type:** `CNAME` | **Name:** `curiohouse` | **Target:** `cname.vercel-dns.com`
5. Setelah HTTPS aktif, buka `https://curiohouse.ridwanfaiz.web.id` di HP → pilih **Add to Home Screen / Install App**.

---

## 9. Rincian Langkah Kecil Fase 1 (Eksekusi Bertahap)
* **Langkah 1A:** Rename folder `blmadanama` → `CurioHouse`, inisialisasi Git & push `docs/PRD.md` + `docs/BLUEPRINT.md`.
* **Langkah 1B:** Inisialisasi `web/` (Next.js + Tailwind + PWA manifest) + halaman Login PIN CEO.
* **Langkah 1C:** Bangun tampilan **Kantor Pixel-Art `CurioHouse`** (Meja Bos + Nolan, Tifa, Rohan, Marika, Ekko, Evelyn + HUD Kairosoft responsif HP & Desktop) dengan data simulasi dulu untuk cek visual.
* **Langkah 1D:** Sambungkan **Supabase** + **3-Tier AI Auto-Fallback** (`Gemini → Groq → OpenRouter`) agar Nolan, Tifa, Rohan, dan Evelyn benar-benar bekerja *real-time*.
* **Langkah 1E:** Tambah skrip awal `worker/` (`yt-dlp`) + deploy ke Vercel (`curiohouse.ridwanfaiz.web.id`) & tes install PWA di HP.
