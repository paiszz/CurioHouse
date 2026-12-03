# CurioHouse — Technical Blueprint & Architecture

> **Domain:** `https://curiohouse.ridwanfaiz.web.id`  
> **Repo GitHub:** `CurioHouse`  
> **Prinsip Pengembangan:** Bertahap per milestone kecil, *free-tier first*, **commit manual oleh pemilik repo** (AI memberikan arahan perintah `git add/commit/push` di tiap akhir langkah).

---

## 1. Tech Stack Final

| Lapisan | Teknologi | Fungsi di CurioHouse | Tahap |
| :--- | :--- | :--- | :--- |
| **Web & PWA** | **Next.js (App Router) + React + TypeScript** | Antarmuka HP (PWA) & Desktop (*Command Center*) + API backend teks | Fase 1 |
| **Styling & Visual** | **Tailwind CSS + HTML5 Canvas (HiDPI Pixel-Art)** | Modern Isometric Creative Office (*high-resolution pixel-art*) & HUD studio | Fase 1 |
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
3. **`episodes`**: Data utama setiap episode (`id`, `channel_id`, `episode_number`, `status`: `draft | researching | scripting | storyboarding | waiting_script_approval | script_approved | producing_audio | rendering | waiting_final_approval | revision_requested | approved | published | error`, `hooks_json`, `selected_script`, `storyboard_json`, `captions_json`, `audio_url`, `video_url`, `hook_score`, `hype_score`, `error_count`, `revision_count`). Dilengkapi partial unique index agar satu channel maksimal memiliki 1 episode aktif.
4. **`agent_states`**: Status *real-time* Bos + 6 karyawan untuk animasi kantor (`agent_id`, `name`, `state`: `idle | working | on_fire | waiting_approval | done | error`, `bubble_text`, `current_episode_id`, `updated_at`).
5. **`worker_jobs`**: Antrean tugas untuk laptop worker (`id`, `episode_id`, `job_type`: `yt_dlp | audio | render`, `payload_json`, `status`, `logs`, `created_at`; diperluas di Migration 004 dengan `locked_by`, `locked_at`, `heartbeat_at`, `attempts`, `max_attempts`, `last_error`, dan partial unique index `worker_jobs_active_episode_type_uniq`).
6. **Transactional RPCs & Storage (`service_role` only, Migrations 003–005)**: Total **12 application RPCs** (plus 2 fungsi internal/trigger: `set_updated_at`, `studio_acquire_worker_reset_lock`):
   * **Migration 003 (4 Studio RPCs):** `studio_start_mission`, `studio_approve_episode`, `studio_request_revision`, `studio_reset_agents_idle`.
   * **Migration 004 (7 Worker Queue RPCs + Private Storage):** `worker_enqueue_job`, `worker_claim_next_job`, `worker_heartbeat_job`, `worker_complete_job`, `worker_fail_job`, `worker_cancel_job`, `worker_recover_stale_jobs`, serta private bucket `curiohouse-media` (`public = false`, batas `100 MB`, allowlist MIME ketat).
   * **Migration 005 (1 Atomic Render RPC):** `worker_complete_render_job` untuk finalisasi atomik job `render` Ekko.

*Skema SQL *version-controlled* (5 file migrasi `001`–`005`), kebijakan RLS default-deny, seed fondasi, dan panduan eksekusi tersedia di `supabase/migrations/`, `supabase/seed.sql`, serta [docs/SUPABASE_SETUP.md](./SUPABASE_SETUP.md).*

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
* **Supabase RLS:** Aktifkan *Row Level Security* pada semua tabel; operasi server memakai `SUPABASE_SECRET_KEY` (fallback kompatibilitas `SUPABASE_SERVICE_ROLE_KEY`) hanya di sisi server.
* **Anti *Command Injection* (`yt-dlp` & `FFmpeg`):**
  * URL yang dikirim ke `yt-dlp` wajib divalidasi dengan *allowlist* domain (`youtube.com`, `youtu.be`, `tiktok.com`, `instagram.com`) dan dijalankan dengan `execFile` / `spawn` (argumen array, **bukan** shell string concatenation).
* **Rate Limiting:** Batasi jumlah klik *generate* per menit agar kuota 3 API key tidak terkuras.

### Aturan Desain (`impeccable` + Modern Isometric Creative Office)
* Gunakan prinsip kerapian *spacing*, hierarki informasi, dan keterbacaan responsif untuk Mobile PWA (`9:16`) & Desktop 2-Column *Command Center*.
* **Identitas Visual:** Terapkan estetika **Modern Isometric Creative Office** dengan *high-resolution pixel-art* (lantai *light oak*, dinding *warm ivory*, latar *charcoal*, furnitur kayu modern & netral kalem, jendela & partisi kaca, pencahayaan alami, bayangan ambien halus).
* **Design Tokens & Tipografi:** Konsisten menggunakan token warna `charcoal`, `light oak`, `warm ivory`, `modern wood / muted neutral`, `muted blue`, `approval yellow`, `success green`, dan `muted red`. Gunakan `Press Start 2P` secara terbatas untuk elemen pixel/display dan `Plus Jakarta Sans` untuk seluruh teks bacaan.

### Spesifikasi Teknis Rendering Kanvas (Phase 1 Redesign)
1. **HiDPI / `devicePixelRatio`-Aware:**
   * Backing store `<canvas>` diskalakan berdasarkan `Math.min(window.devicePixelRatio || 1, 2)` terhadap ukuran logis kanvas agar tajam di layar Retina HP & Desktop tanpa memboroskan GPU.
2. **Antialiasing Terkontrol + Estetika Pixel-Art:**
   * Elemen arsitektur modern (pencahayaan alami, bayangan ambien, kaca partisi) dapat memakai *controlled antialiasing*, sedangkan sprite karakter, ikon, dan detail pixel-art tetap mempertahankan tepi tajam (`imageSmoothingEnabled = false` pada pass sprite / rasterisasi grid yang rapi).
3. **Offscreen Canvas Caching untuk Lingkungan Statis:**
   * Lapisan ruangan statis (lantai *light oak*, dinding *warm ivory*, jendela, partisi kaca, furnitur statis, bayangan ambien) dirender sekali ke *offscreen canvas* per perubahan channel (`Distriklol` / `LunaVault`) atau *resize*, lalu di-`drawImage()` tiap frame.
4. **Pemisahan Loop Animasi Karakter Dinamis:**
   * Loop animasi hanya merender ulang entitas dinamis yang berubah (kursi/karakter, animasi mengetik/berjalan, *handoff*, efek *On Fire*, lampu monitor/EQ, popup stat) dengan *depth-sorting* sumbu `y` pada grid isometrik tunggal.
5. **Akurasi Hit-Testing & Koordinat Balon Dialog:**
   * Konversi koordinat klik/tap layar ke koordinat logis kanvas wajib memperhitungkan rasio `getBoundingClientRect()` (independen dari DPR) agar tap karakter & workstation presisi di semua rasio layar, dan koordinat balon dialog DOM (`xPct`, `yPct`) diturunkan langsung dari posisi logis kepala karakter.
6. **Prioritas Performa Mobile PWA:**
   * Hindari `shadowBlur` berat di dalam loop animasi; gunakan poligon bayangan semi-transparan pre-baked, batasi FPS adaptif/stepped yang halus, serta jeda loop saat tab tidak aktif (`document.hidden`).

---

## 8. Deployment & Custom Subdomain
1. Hubungkan repo GitHub **`CurioHouse`** ke **Vercel** (set *Root Directory* ke `web`).
2. Masukkan Environment Variables di Vercel:
   * `CEO_PIN_HASH` (atau Auth secret)
   * `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY` *(fallback kompatibilitas: `SUPABASE_SERVICE_ROLE_KEY`)*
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

---

## 10. Distriklol Cinematic 3D Comedy Camera System (`IMPLEMENTED` — Phase 3.9) & Batas Arsitektur LunaVault

> **Hubungan Dokumen:** Kebutuhan produk, status fitur, dan *acceptance criteria* ditetapkan di [docs/PRD.md](./PRD.md) (Bagian 7 & 8.1). Bagian ini mendokumentasikan arsitektur teknis aktual, alur data, kontrak opsional `cameraPlan`, pembagian tanggung jawab lapisan, dan cakupan pengujian. **Status Distriklol Camera System: `IMPLEMENTED` (Phase 3.9 Step 1–4C). Status LunaVault Motion Graphics System: `DEFERRED FEATURES`.**

### 10.1 Kondisi Aktual Terverifikasi (`VERIFIED CURRENT BEHAVIOR`)
Berdasarkan audit source code aktual (pasca-Phase 3.9 Step 1–4C):
* [video/src/shared/easing.ts](../video/src/shared/easing.ts) menyediakan utilitas math & easing murni deterministik (`linear`, `ease_out_cubic`, `ease_in_out_sine`, `snap_out`) yang aman terhadap `NaN`/`Infinity`.
* [video/src/distriklol/camera/types.ts](../video/src/distriklol/camera/types.ts) & [video/src/distriklol/camera/evaluator.ts](../video/src/distriklol/camera/evaluator.ts) mengimplementasikan `evaluateDistriklolCamera()` (12 preset, *hold*, `subBeats`, array guard, dan fallback easing tidak dikenal ke `baseProfile.defaultEasing`).
* [video/src/distriklol/scene/sceneConfig.ts](../video/src/distriklol/scene/sceneConfig.ts) & [DistriklolScene3D.tsx](../video/src/distriklol/scene/DistriklolScene3D.tsx) menggerakkan kamera perspektif Three.js (`BASE_CAMERA_POSITION = [0, 2.15, 7.6]`, `BASE_CAMERA_LOOK_AT = [0, 0.45, -1.5]` terkalibrasi untuk lantai 3D Option C+, `FOV = 40°`) secara deterministik dari `rig3D` tanpa `useFrame` delta time.
* [video/src/distriklol/layoutConfig.ts](../video/src/distriklol/layoutConfig.ts), [CharacterPuppetLayer.tsx](../video/src/distriklol/components/CharacterPuppetLayer.tsx), [ComedySubtitles.tsx](../video/src/distriklol/components/ComedySubtitles.tsx), dan [DistriklolTopHud.tsx](../video/src/distriklol/components/DistriklolTopHud.tsx) mengimplementasikan **Option C+ Platform Safe Universal Layout** (`CHARACTER_DISPLAY_HEIGHT = 780`, `CHARACTER_BOTTOM_PX = 595`, `SUBTITLE_SAFE_BOTTOM_PX = 450`, `SUBTITLE_LEFT_PX = 90`, `SUBTITLE_RIGHT_PX = 170`, `TOP_HUD_TOP_PX = 225`, `TOP_HUD_LEFT_PX = 64`, `TOP_HUD_RIGHT_PX = 170`) dengan `puppet25D` membungkus karakter beserta contact shadow dan `puppetMotion` di container dalam.
* [web/src/lib/ai/contracts/prompts.ts](../web/src/lib/ai/contracts/prompts.ts), [validators.ts](../web/src/lib/ai/contracts/validators.ts), [rohan.ts](../web/src/lib/ai/agents/rohan.ts), [worker/src/ekko/contracts.py](../worker/src/ekko/contracts.py), [video/src/contracts.ts](../video/src/contracts.ts), dan [video/src/distriklol/viewModel.ts](../video/src/distriklol/viewModel.ts) meneruskan `cameraPlan` opsional khusus Distriklol dengan `render_props.json` tetap terkunci pada `schemaVersion: 1`.
* [video/src/shared/camera.ts](../video/src/shared/camera.ts) & [video/src/lunavault/viewModel.ts](../video/src/lunavault/viewModel.ts) tetap melayani **LunaVault** secara terisolasi tanpa membaca `cameraPlan`.

### 10.2 Arsitektur Distriklol (`IMPLEMENTED`)
1. **Single-Source Deterministic Camera Evaluator (`video/src/distriklol/camera/`):**
   * Menghitung state kamera per `(frame, fps, sceneProgress, sceneDurationSec, cameraPlan | legacyCamera)` secara murni (*pure function*, nol `Math.random()`, nol wall-clock).
   * Menghasilkan **dua proyeksi tersinkronisasi** dari satu state logis:
     * `rig3D`: `{ position: [x, y, z], lookAt: [x, y, z], fov }` untuk `DistriklolScene3D`.
     * `puppet25D`: `{ scale, translateXPx, translateYPx, rotateDeg, cssTransform }` untuk `CharacterPuppetLayer` dengan rasio parallax terkontrol.
2. **Kopling Bayangan, Layout Option C+, & Anti-Clipping:**
   * Transformasi `puppet25D` diterapkan pada container *grounded* yang membungkus karakter **beserta** bayangan kontaknya (`bottom: 595px`, `displayHeight: 780px`, `transformOrigin: 50% 94%`), sedangkan `puppetMotion` (bounce/tilt/breathing) tetap di dalam container karakter agar bayangan tidak pernah lepas dari sepatu.
   * Batas clamping ketat di `evaluator.ts`: skala puppet `0.88..1.32`, Z kamera `5.2..9.2`, FOV `34..48`, `translateX` maks `±180px` (diperketat dinamis saat zoom-in), `translateY` `±90px`, dan `rotate` `±6°`.
3. **Mekanisme Pemilihan Gerak (Shot, Hold, & Sub-Beat):**
   * Setiap scene mendukung fase gerak ber-easing (`movementDurationSec` atau `1 - holdRatio`) diikuti fase **camera hold** agar dialog dan subtitle terbaca tenang.
   * Dukungan opsional `subBeats[]` (maksimal **2 item valid per scene** pada lapisan Rohan & Worker) memungkinkan transisi framing internal dalam 1 scene tanpa memecah aset scene.

### 10.3 Alur Data Aktual (`IMPLEMENTED`)
```text
Rohan Prompt (web/src/lib/ai/contracts/prompts.ts — Distriklol only)
  └─► Web Contract & Soft Sanitizer (types.ts + validators.ts)
        └─► episodes.storyboard_json (web/src/lib/ai/agents/rohan.ts — field wajib `camera` + opsional `cameraPlan?`)
              └─► Worker Defensive Sanitizer & Passthrough (worker/src/ekko/contracts.py — `schemaVersion: 1`)
                    └─► render_props.json (`storyboard[i].cameraPlan?` & `timeline[i].cameraPlan?`)
                          └─► Video Camera Evaluator (viewModel.ts → evaluateDistriklolCamera)
                                ├─► DistriklolScene3D (`rig3D`: position, lookAt, fov)
                                └─► CharacterPuppetLayer (`puppet25D` parallax + `puppetMotion`)
```

### 10.4 Kontrak Storyboard `cameraPlan` (`IMPLEMENTED`, Backward-Compatible `schemaVersion: 1`)
Field wajib `camera: string` pada `RohanSceneItem`, `StoryboardScene`, `RenderStoryboardScene`, dan `RenderTimelineScene` **tidak diubah**. Ditambahkan objek opsional `cameraPlan?: DistriklolCameraPlan` (dicerminkan sebagai `RohanCameraPlan` di `web/` dan disanitasi sebagai `dict | None` di `worker/`):
```ts
// IMPLEMENTED — opsional khusus Distriklol pada storyboard_json & render_props.json (schemaVersion: 1)
export type DistriklolCameraPreset =
  | "static" | "wide_shot" | "medium_shot" | "close_up"
  | "slow_zoom_in" | "slow_zoom_out" | "pan_left" | "pan_right"
  | "snap_zoom_in" | "reaction_shake" | "off_center_left" | "off_center_right";

export type DistriklolCameraPlan = {
  shotType?: "wide" | "medium" | "close_up" | "reaction";
  preset?: DistriklolCameraPreset;
  target?: "character_center" | "character_face" | "environment_wide" | "left_third" | "right_third";
  movementDurationSec?: number; // finite, 0 < v <= 10
  easing?: "linear" | "ease_out_cubic" | "ease_in_out_sine" | "snap_out";
  holdRatio?: number; // finite, clamped 0..1 — porsi akhir scene saat kamera diam stabil
  characterFraming?: "center" | "left" | "right";
  transition?: "hard_cut" | "punch_cut";
  subBeats?: Array<{
    atProgress: number; // finite, clamped 0..1
    preset: DistriklolCameraPreset;
    durationSec?: number; // finite, 0 < v <= 10
  }>; // maksimal 2 item valid per scene (sanitasi Web & Worker)
};
```
* **Aturan Sanitasi, Soft Failure, & Fallback:**
  * Hanya plain object/mapping yang diterima di root (`null`, primitif, boolean, dan array dianggap invalid → `None`/`undefined`).
  * Field tambahan tidak dikenal dan nilai enum tidak dikenal dibuang pada level field (**soft failure** — tidak pernah menolak storyboard selama 7 field wajib lama valid).
  * Nilai numerik menolak boolean, `NaN`, dan `±Infinity`; `movementDurationSec` dan `subBeats[].durationSec` wajib `0 < v <= 10` (di luar rentang dibuang); `holdRatio` dan `subBeats[].atProgress` di-clamp ke `[0, 1]`.
  * `subBeats` dibatasi maksimal **2 item valid per scene** (item rusak dilewati); jika seluruh hasil sanitasi kosong, key `"cameraPlan"` tidak ditulis.
  * **Backward Compatibility & Fallback:** Tidak diperlukan migrasi database maupun kenaikan `schemaVersion`. Jika `cameraPlan` tidak ada, kosong, atau invalid, `evaluateDistriklolCamera()` otomatis jatuh kembali ke parsing string legacy `timeline[i].camera` (dan easing tidak dikenal jatuh ke `baseProfile.defaultEasing`).
  * **Isolasi LunaVault (3 Lapis):** Prompt Rohan hanya menginstruksikan `cameraPlan` untuk `slug === "distriklol"`; validator & persistensi Web (`channelSlug`) serta Worker `validate_episode_render_input()` (`channel_slug`) membuang `cameraPlan` untuk channel selain Distriklol; dan `LunaVaultComposition` tidak membaca `cameraPlan`.

### 10.5 Pembagian Tanggung Jawab Modul & Batas Arsitektur LunaVault
| Modul / Sistem | Status | Tanggung Jawab |
| :--- | :--- | :--- |
| **Web / Rohan** (`web/src/lib/ai/contracts/*`, `web/src/lib/ai/agents/rohan.ts`) | `IMPLEMENTED` | Prompt `cameraPlan` khusus Distriklol, soft sanitization, dan persistensi `episodes.storyboard_json` dengan isolasi LunaVault. |
| **Worker** (`worker/src/ekko/contracts.py`) | `IMPLEMENTED` | Defensive sanitization (`allow_nan=False`), isolasi channel eksplisit di `validate_episode_render_input()`, serta passthrough `storyboard` & `timeline` ke `render_props.json` (`schemaVersion: 1`). |
| **Shared Infrastructure** (`video/src/shared/timeline.ts`, `subtitles.ts`, `easing.ts`, `video/src/contracts.ts`) | `IMPLEMENTED` | Resolusi frame/timeline deterministik, sinkronisasi kata, easing murni, validasi path, & kontrak `RenderProps` `schemaVersion: 1`. **Tidak** mendikte gaya visual channel. |
| **Distriklol Camera & Layout System** (`video/src/distriklol/camera/*`, `layoutConfig.ts`, `sceneConfig.ts`, `viewModel.ts`, `DistriklolScene3D.tsx`, `CharacterPuppetLayer.tsx`) | `IMPLEMENTED` | Cinematic 3D Comedy Camera System (evaluator deterministik 12 preset, kopling `rig3D ↔ puppet25D`, *hold*, `subBeats`, dan layout Option C+). |
| **LunaVault Motion Graphics System** (`video/src/lunavault/*`) | `DEFERRED FEATURES` | Sistem terpisah khusus *dark documentary motion graphics*: transformasi layer, parallax antar-elemen, pergerakan dokumen bukti, fokus & highlight objek bukti (koran/peta/stempel), animasi tipografi & HUD, transisi komposisi, dan gerak halus *Sang Arsiparis*. **Bukan** turunan preset kamera Distriklol. |

### 10.6 Cakupan Pengujian Offline (`VERIFIED`)
Seluruh lapisan kamera Distriklol telah diverifikasi secara offline tanpa akses layanan eksternal:
1. **Video tests (`npx --prefix video tsx --test video/tests/*.test.ts`):** 40/40 lulus — mencakup shared easing, determinisme 12 preset, *hold*, `subBeats`, clamping, kopling `rig3D ↔ puppet25D`, Option C+ `layoutConfig`, wiring `viewModel` → `evaluator` (Step 4A), defensive guards (array & unknown easing), serta isolasi LunaVault.
2. **Worker tests (`python -m unittest discover -s worker/tests -v`):** 90/90 offline lulus (4 opt-in live/real render skipped) — mencakup `_sanitize_camera_plan`, batas `subBeats` maks 2, `allow_nan=False`, backward compatibility storyboard lama, isolasi LunaVault, dan passthrough hingga `render_props.json` (Step 4B).
3. **Web tests (`node web/tests/*.test.mjs` & `tsc -p web/tsconfig.json --noEmit`):** 107/107 lulus — mencakup isolasi prompt Distriklol vs LunaVault, `sanitizeRohanCameraPlan`, soft failure, dan persistensi `episodes.storyboard_json` (Step 4C).
4. **Validasi visual offline (`concurrency=1`):** Render offline 6 detik `Distriklol` pada Step 3 terverifikasi secara visual (contact sheet + frame `1080×1920`) dan strict FFprobe QA untuk grounding 3D Option C+ tanpa clipping/overlap.

---

## 11. Phase 3.10 — Marika Voice Direction Engine (`IMPLEMENTED` — Feature-Flagged) & Checkpoint Step 2F.0

> **Status:** `IMPLEMENTED` (Step 1 s.d. Step 2E.1 ter-commit pada `main` @ `1214683`, **feature-flagged off secara default**). Jalur single-shot produksi lama tetap menjadi jalur default (`WORKER_VOICE_DIRECTION_ENABLED=false`). Kode tersedia ≠ fitur produksi aktif.

### 11.1 Cakupan Terimplementasi (`IMPLEMENTED`, Commit `bd22dc1` → `1214683`)
* **Step 1 (`bd22dc1`):** Profil suara Edge-TTS per channel (`worker/src/marika/voice_profiles.py`: `Distriklol` `+8%` / `+2Hz`, `LunaVault` `-6%` / `-5Hz`, keduanya `id-ID-ArdiNeural`) dan offline A/B test harness (`ab_voice_test.py`).
* **Step 2A (`fad2bcd`):** Abstraksi provider TTS (`worker/src/marika/providers/base.py`: `TtsProviderRegistry`, `ProviderCapabilities`, `ProviderVoiceIdentity`, `TtsSynthesisRequest`, `ProviderSynthesisResult`, `validate_synthesis_result()` dengan `math.isfinite()` & batas durasi aktual) serta `EdgeTtsAdapter` (`edge_tts_adapter.py`).
* **Step 2B (`f949fb5`):** Voice Direction & Speech Segmentation (`worker/src/marika/voice_direction.py`: `ScriptAnalyzer`, `VoiceDirectionProfile`, `SpeechSegmenter` dengan cap 12 segmen & merge prioritas 4-tier yang melindungi `punchline_beat` / `suspense_reveal`, serta `ProsodyController` berbasis `ProviderCapabilities`).
* **Step 2C (`306764d`):** Audio Assembly & Integer-Tick Timestamp Reconstruction (`worker/src/marika/audio_assembly.py`: `SegmentSynthesisOrchestrator`, `AudioAssembler` via PCM WAV `44.1 kHz` 16-bit stereo, `TimestampReconstructor` berbasis integer PCM frames & integer 100-ns ticks, `AudioValidator` pre-upload gate, dan integrasi feature-flagged di `handler.py` & `config.py`).
* **Step 2D.1 (`de7e175`):** Suite integrasi, regresi `WorkerPoller`, pengukuran transien sintetis 12 segmen, dan pengukuran resource offline (`worker/tests/test_step2d_integration.py`).
* **Step 2E.1 (`1214683`):** Hybrid Trailing-Silence Trimming & Micro Fade-Out (`TrailingSilenceTrimPolicy`, `resolve_trailing_silence_policy()`, `ticks_to_pcm_frames_ceil()`, `analyze_trailing_silence_trim()` dengan partial window & stereo RMS anti-phase-cancellation, `apply_linear_fade_out_pcm_s16le()`, perlindungan segmen terakhir, serta metadata observabilitas per segmen).

### 11.2 Kontrak Produksi & Feature Flag (`VERIFIED`)
* **Feature Flag Default `false`:** `WorkerConfig.voice_direction_enabled` (`WORKER_VOICE_DIRECTION_ENABLED`) bernilai default `false` ([worker/src/config.py](../worker/src/config.py)). Jalur single-shot produksi lama di [worker/src/marika/handler.py](../worker/src/marika/handler.py) tetap berjalan secara default tanpa perubahan perilaku.
* **Kompatibilitas Ekko `timestamps.json` v1:** Output `timestamps.json` mempertahankan skema v1 (`version: 1`, `words[]` non-empty, `offsetTicks`, `durationTicks`, `startSec`, `endSec`, `durationSec`) dan lolos `validate_timestamps_document()` di [worker/src/ekko/contracts.py](../worker/src/ekko/contracts.py). `AudioValidator` bersifat **fail-closed** jika provider tidak menghasilkan word timestamps.
* **Verifikasi Offline (`VERIFIED` @ `1214683`):** Seluruh suite Worker lulus **132 PASS / 0 FAIL / 4 SKIPPED** (4 skipped adalah tes opt-in live Remotion Chromium).

### 11.3 Checkpoint Step 2F.0 — Audit Keterbatasan Prosody (`VERIFIED`)
Berdasarkan audit read-only Step 2F.0 terhadap kode aktual (`1214683`) dan evaluasi uji live lokal terkontrol Step 2D.2 & 2E.2:
* **Perilaku Kode Terverifikasi (`VERIFIED`):**
  * `EdgeTtsAdapter` hanya mendukung `rate` dan `pitch` statis per segmen (`supports_emotion=False`, `supports_emphasis=False`, `supports_explicit_pause=False`).
  * `ProsodyController` mendegradasi `emotion_hint` dan `emphasis_level` menjadi `None` pada jalur Edge-TTS (`degraded_controls`).
  * Kontrol prosody lanjutan (*pitch contour*, *word emphasis*, *sentence-ending style*) belum tersedia pada adapter Edge-TTS.
  * Segmentasi memanggil `adapter.synthesize()` secara terpisah untuk tiap segmen (5–12 panggilan), berpotensi memutus kesinambungan intonasi antarkalimat.
* **Evaluasi Subjektif Pendengaran (Terpisah dari Uji Teknis):** Uji teknis Step 2D.2 & 2E.2 lulus validasi audio, Ekko v1, dan bebas drift; namun evaluasi pendengaran CEO menyatakan karakter suara Edge-TTS masih terlalu datar/template — khususnya belum memenuhi target ekspresi komedi `Distriklol`.

### 11.4 Rencana Step 2F.1 — Blind A/B Evaluation (`PLANNED — NOT IMPLEMENTED`)
* **Status:** `PLANNED — NOT IMPLEMENTED` (belum ada kode, skrip, maupun keputusan provider final).
* **Kandidat Perbandingan:** Edge-TTS (baseline) vs **ElevenLabs** vs **Gemini TTS** untuk konteks channel `Distriklol` dan `LunaVault`.
* **Keputusan Provider:** Pemilihan provider TTS final untuk masing-masing channel **belum ditentukan** dan wajib menunggu hasil evaluasi Step 2F.1 (validitas akses ElevenLabs & kuota Gemini TTS saat ini masih `UNVERIFIED`).

---

## 12. Google Antigravity Integration (`PLANNED DESIGN — NOT IMPLEMENTED`)

> **Status:** `PLANNED DESIGN — NOT IMPLEMENTED` (`NOT STARTED`). Belum ada tabel baru, migrasi SQL, RPC baru, SDK terpasang, UI konfigurasi, maupun Local Agent Bridge di repository. Seluruh poin di bawah adalah arah arsitektur target, bukan implementasi berjalan.

### 12.1 Arah Arsitektur yang Direncanakan (`PLANNED DESIGN`)
* **Dual-Provider Model:** Menjadikan **Google Antigravity** sebagai intended primary AI provider untuk karyawan teks CurioHouse, sementara **API Provider** 3-Tier eksisting (`Gemini → Groq → OpenRouter` di `web/src/lib/ai/router.ts`) tetap dipertahankan sebagai alternatif.
* **Konfigurasi Per Karyawan:** Pemilihan provider dan model secara manual per karyawan virtual (`Nolan`, `Tifa`, `Rohan`, `Evelyn`), tanpa merusak fallback default env saat ini.
* **Pull-Based Local Agent Bridge (Usulan Desain):** Memanfaatkan pola antrean pull-based Supabase (`public.worker_jobs`) yang sudah terbukti di Local Worker — **tanpa** membuka port publik laptop maupun inbound tunnel ke `localhost`.
* **Startup Manual & Isolasi Keamanan:** Local Agent Bridge dijalankan secara manual saat dibutuhkan (mirip `python -m worker.main`), membatasi agen teks pada kapabilitas **read-only secara default**, dan tetap memvalidasi seluruh output terstruktur melalui validator skema eksisting (`web/src/lib/ai/contracts/validators.ts`) sebelum disimpan ke database.

### 12.2 Pertanyaan Kelayakan yang Belum Terselesaikan (`UNVERIFIED`)
Sebelum implementasi atau migrasi apa pun, poin berikut wajib diverifikasi melalui spike terisolasi:
1. Mekanisme autentikasi **headless** Antigravity di Windows tanpa membuka IDE Antigravity.
2. Ketersediaan, kompatibilitas wheel Windows, dan stabilitas paket `google-antigravity` Python SDK pada `worker/.venv`.
3. Dukungan parameter pemilihan model individual per agent pada `LocalAgentConfig`.
4. Batas kuota dan rate limit eksekusi programatik.
5. Footprint RAM dan storage pada laptop host (Lenovo LOQ ~11.71 GB RAM) agar tidak berbenturan dengan FFmpeg/Remotion.
6. Interaksi alur job teks asinkron dengan antrean `worker_jobs`, timeout, retry, fallback saat Bridge offline, dan stream SSE `/api/studio/stream`.

---

## 13. Implementation Status & Revision History

* Ringkasan status fitur (`IMPLEMENTED`, `VERIFIED`, `PLANNED`, `PLANNED DESIGN — NOT IMPLEMENTED`, `DEFERRED`) mengikuti acuan tunggal pada [docs/PRD.md](./PRD.md) (Bagian 8.1) agar tidak terjadi duplikasi.

### Revision History
| Versi | Tanggal | Ringkasan Perubahan |
| :--- | :--- | :--- |
| `v1.0` | Phase 1A–1D | Blueprint awal arsitektur monorepo, 3-Tier AI Router, skema DB, keamanan, dan desain kanvas HiDPI. |
| `v1.1` | 2026-12-01 (Phase 3.8) | Penambahan Bagian 10 (Distriklol Cinematic 3D Comedy Camera System `PLANNED DESIGN`, kontrak opsional `cameraPlan`, batas arsitektur LunaVault `DEFERRED FEATURES`, strategi pengujian offline) dan Bagian 11 (Revision History). |
| `v1.2` | 2026-12-01 (Phase 3.9 Step 4D) | Sinkronisasi Bagian 10 ke status `IMPLEMENTED` / `VERIFIED` sesuai Phase 3.9 Step 1–4C (alur end-to-end Rohan → Worker → Video, aturan sanitasi & batas 2 `subBeats`, layout Option C+, pembagian tanggung jawab lapisan, dan isolasi LunaVault `DEFERRED FEATURES`). |
| `v1.3` | 2026-12-03 (Phase 3.10 Doc Sync) | Pembaruan Bagian 5 (5 migrasi, 12 application RPCs + 2 fungsi internal/trigger, bucket `curiohouse-media`), penambahan Bagian 11 (Phase 3.10 Marika Voice Direction Engine `IMPLEMENTED` feature-flagged off, Checkpoint Step 2F.0, rencana Step 2F.1 `PLANNED — NOT IMPLEMENTED`), dan Bagian 12 (Google Antigravity Integration `PLANNED DESIGN — NOT IMPLEMENTED`). |
