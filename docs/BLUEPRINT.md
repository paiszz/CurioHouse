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

## 12. Antigravity CLI Bridge Integration (`PLANNED DESIGN — NOT IMPLEMENTED`, Milestone 3.1 Spec)

> **Status:** `PLANNED DESIGN — NOT IMPLEMENTED` (Tahap 3 — Design & Spec, Milestone `3.1`). Belum ada migrasi SQL baru, RPC baru, handler CLI di `worker/`, maupun UI konfigurasi provider di `web/`. Seluruh rancangan di bawah mengacu pada hasil feasibility study empiris Tahap 2A–2D *(tercatat pada riwayat audit sesi, belum berupa file laporan di repository)* dan keputusan arsitektur pemilik sistem.

### 12.1 Keputusan Arsitektur & Konteks Penggunaan
Berdasarkan feasibility audit Tahap 1–2D, jalur **Google Antigravity Python SDK (`google-antigravity`)** **tidak dipilih** karena autentikasi resminya bergantung pada `GEMINI_API_KEY` atau Vertex AI ADC, bukan sesi akun Google AI Pro. Jalur yang ditetapkan adalah **Antigravity CLI Bridge** menggunakan **`agy` CLI `v1.5.14`** melalui `subprocess` pada Local Worker.

* **Konteks Penggunaan Host:**
  * Single-user pada laptop pribadi **Windows 11 Home Single Language** (`Build 26300.10075`), RAM total `11.71 GB` (free RAM teramati ~`1.55 GB`), free disk `C:` ~`16.17 GB`.
  * **Satu akun Google AI Pro** digunakan bersama oleh 4 karyawan teks: **`Nolan`**, **`Tifa`**, **`Rohan`**, dan **`Evelyn`** *(Marika tetap memakai TTS Engine/FFmpeg; Ekko tetap memakai Remotion/Three.js/FFmpeg tanpa LLM)*.
  * Eksekusi bersifat **serial** (berurutan, tidak paralel), **Local Worker** dijalankan manual saat pemilik ingin memproduksi episode, dan seluruh output karyawan teks tetap melewati **approval pemilik di Web Studio**.
* **Keputusan Isolasi (Risk Acceptance Pemilik):**
  * Untuk tahap ini, **tidak menggunakan Docker/VM** dan **tidak membuat akun Windows terpisah** demi menjaga konsumsi RAM/disk dan kesederhanaan operasional.
  * Pemilik menerima risiko sisa dari hasil audit keamanan Tahap 2B–2D dengan syarat seluruh guardrail CLI & Worker di Bagian 12.2 diterapkan secara wajib.
  * Isolasi akun Windows standar terpisah (+ NTFS ACL & Windows Job Object) dicatat sebagai **opsi hardening opsional masa depan**, bukan *blocker* implementasi saat ini.

### 12.2 Guardrail Wajib CLI & Local Worker
Setiap pemanggilan `agy` v1.5.14 dari Local Worker wajib menerapkan seluruh konfigurasi berikut tanpa pengecualian:
1. **Session `--settings` per job** (file JSON sementara khusus sesi, tidak mengubah `~/.gemini/antigravity-cli/settings.json` global):
   * `"agentMode": ""` *(mematikan default `auto` mode)*
   * `"toolPermission": "strict"`
   * `"allowNonWorkspaceAccess": false`
   * `"disableSlashCommands": true`
   * `"useG1Credits": false` *(mencegah pemakaian AI Credits tambahan otomatis)*
   * `"permissions": { "allow": [], "ask": [], "deny": ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"] }`
2. **Isolasi `cwd` & Argumen Aman:** Dijalankan via array argumen (`subprocess.Popen`, tanpa shell interpolation, tanpa `--dangerously-skip-permissions`, tanpa `--mode plan`) dengan `cwd` pada direktori temporary kosong khusus job di luar repository CurioHouse.
3. **Output & Schema Terstruktur:** Wajib menyertakan `--output-format stream-json`, `--json-schema <schema_file>`, dan `--disable-slash-commands`.
4. **Fail-Closed Stream Audit di Worker:** Worker memindai seluruh event `step_update` pada output `stream-json`. Jika ditemukan event `step_type == "tool"` dengan `state == "DONE"`, Worker **wajib menolak hasil** dan menandai job sebagai pelanggaran guardrail.
5. **Batas Waktu & Pembersihan:** Wajib memasang `--print-timeout` eksplisit + outer timeout Python + penghentian process tree Windows via `taskkill /PID <pid> /T /F`.
6. **Eksekusi Serial:** Maksimal 1 proses `agy` aktif pada satu waktu dan **dilarang berjalan bersamaan dengan rendering berat Ekko** (`Remotion` / `FFmpeg`).
7. **Validasi Ulang Output:** Payload terstruktur (`structured_output`) wajib divalidasi kembali melalui validator kontrak CurioHouse (`web/src/lib/ai/contracts/validators.ts`).

> [!WARNING]
> **Peringatan Keamanan Eksplisit:** Audit empiris (Tahap 2B.4) membuktikan bahwa **`search_web` tetap berhasil berjalan (`state: "DONE"`)** meskipun `permission_mode: "strict"` dan 6 wildcard `permissions.deny` telah diterapkan. Sejumlah tool bawaan lain (`invoke_subagent`, `run_workflow`, `schedule`, `delete_knowledge`, `generate_image`, `notebook_execution`) berstatus `UNVERIFIED`, dan `--sandbox` belum terbukti aktif secara runtime (`UNVERIFIED`). Audit `stream-json` di Worker merupakan **deteksi pasca-kejadian**, bukan pencegahan mutlak sebelum tool dieksekusi. Oleh karena itu, konfigurasi ini **bukan sandbox atau isolasi keamanan sempurna**.

### 12.3 Desain Dual-Provider & Konfigurasi Model per Karyawan (`PLANNED DESIGN — NOT IMPLEMENTED`, Milestone 3.2 Spec)
| Provider | Mekanisme Eksekusi | Autentikasi | Peran |
| :--- | :--- | :--- | :--- |
| **`antigravity`** | `agy` CLI `v1.5.14` dieksekusi oleh **Local Worker** *(tidak dipanggil langsung dari browser atau API Route Web Studio)* | Sesi Google AI Pro OAuth lokal | Provider utama (opsional per karyawan) |
| **`api_3tier`** | Router server-side eksisting (`web/src/lib/ai/router.ts`: `generateStructuredJson`, urutan `Gemini → Groq → OpenRouter`) | `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` | Jalur API eksisting yang tetap dipertahankan penuh |

#### 12.3.1 Kondisi Aktual Terverifikasi (`VERIFIED`) vs Penyimpanan Konfigurasi (`PLANNED DESIGN`)
* **Kondisi Aktual (`VERIFIED`):** Saat ini belum ada tabel atau mekanisme penyimpanan preferensi provider/model per karyawan di Supabase maupun UI. Model API 3-Tier didefinisikan secara global di [web/src/lib/ai/env.ts](../web/src/lib/ai/env.ts) (`gemini`: `gemini-2.5-flash` / `GEMINI_MODEL`, `groq`: `llama-3.3-70b-versatile` / `GROQ_MODEL`, `openrouter`: `openrouter/free` / `OPENROUTER_MODEL`), kesiapan env diperiksa lewat `GET /api/ai/readiness`, dan `GenerateStructuredJsonOptions<T>` di [web/src/lib/ai/types.ts](../web/src/lib/ai/types.ts) belum mendukung override model per pemanggilan.
* **Penyimpanan yang Direkomendasikan (`PLANNED DESIGN`):** Tabel baru di Supabase (mis. `public.agent_ai_configs`, RLS `service_role` only, diakses via CEO-authenticated Route Handler) — **bukan** file lokal (karena Vercel serverless bersifat *ephemeral*) dan **bukan** `localStorage` browser (karena harus sinkron antar HP PWA, Desktop, server Next.js, dan Local Worker).
* **Struktur Konfigurasi Per Karyawan (`Nolan`, `Tifa`, `Rohan`, `Evelyn`) — Keputusan Final: *Default yang dapat diubah manual*:**
  * `agent_id`: `'nolan' | 'tifa' | 'rohan' | 'evelyn'` *(eksklusif 4 karyawan teks; `boss`, `marika`, dan `ekko` tidak masuk konfigurasi LLM ini)*.
  * `provider`: `'antigravity' | 'api_3tier'` *(provider default/aktif karyawan; tiap karyawan boleh memakai provider berbeda)*.
  * `model`: slug model spesifik untuk `antigravity` (dari katalog `agy models`), atau `"auto"` / model tier yang didukung untuk `api_3tier`.
  * `updated_at`: timestamp pembaruan terakhir untuk sinkronisasi snapshot & UI.
  * **Validasi Kombinasi:** Server menolak kombinasi provider/model yang tidak valid (model Antigravity wajib cocok dengan katalog `agy models` tersinkronisasi; model API 3-Tier wajib cocok dengan tier/model yang didukung adapter `gemini`/`groq`/`openrouter`).
  * **Fallback Default Jika Belum Terkonfigurasi (`NEEDS CONFIRMATION`):** Jika baris karyawan belum ada di DB, sistem memakai baseline default server (rekomendasi: `api_3tier` + `"auto"` agar langsung bekerja tanpa bergantung pada Worker, atau `antigravity` bila dikonfirmasi pemilik). Model default spesifik per karyawan juga berstatus `NEEDS CONFIRMATION` sebelum implementasi.

#### 12.3.2 Pengelolaan Daftar Model (Model Catalog — `PLANNED DESIGN`)
* **Antigravity (`agy models` → Sinkronisasi Lokal ke Supabase):** Karena `agy` hanya dapat berjalan di laptop lokal dan browser/Vercel dilarang memanggil CLI langsung, **Local Worker** menjalankan `agy models` saat startup (serta pembaruan berkala/manual) lalu menyinkronkan daftar `{ slug, label, synced_at }` ke metadata katalog di Supabase (`PLANNED DESIGN`). Web Studio membaca daftar tersebut lewat Route Handler CEO-authenticated. Jika belum pernah disinkronkan, UI menampilkan status belum tersinkronisasi tanpa mengarang daftar model.
* **API 3-Tier (Dari Backend Server):** Diambil langsung dari konfigurasi server aktual (`getAiEnvStatus()` di `web/src/lib/ai/env.ts` via `GET /api/ai/readiness`), menampilkan model aktif tiap tier (`gemini-2.5-flash`, `llama-3.3-70b-versatile`, `openrouter/free`, atau override env) beserta status `configured: true/false`.

#### 12.3.3 Antarmuka Web Studio & Snapshot Konfigurasi Job (`PLANNED DESIGN`)
* **Lokasi UI (`InspectionPanel.tsx`):** Menambahkan seksi **"Konfigurasi Otak AI"** di dalam [InspectionPanel.tsx](../web/src/components/InspectionPanel.tsx) yang muncul otomatis saat karyawan terpilih (`selectedAgentId`) adalah `nolan`, `tifa`, `rohan`, atau `evelyn` (berfungsi seragam di panel kanan Desktop Command Center dan bottom sheet Mobile PWA). Menampilkan provider & model aktif, dropdown ubah manual, indikator ketersediaan (status Local Worker `Online/Offline` + waktu sinkronisasi `agy models`; status kesiapan 3 tier API), pemberitahuan bahwa Antigravity memerlukan Local Worker aktif, serta catatan eksplisit bahwa fallback ke API 3-Tier bersifat manual.
* **Snapshot Konfigurasi per Job (`config_snapshot`):** Saat job teks dibuat untuk `worker_jobs` (Milestone `3.3`), server membekukan konfigurasi aktif karyawan menjadi objek *immutable*:
  `{ schemaVersion: 1, agentId, provider, model, apiTierOrder, capturedAt, sourceConfigUpdatedAt }`.
  * Job yang sudah `queued` atau `running` **wajib** memakai `config_snapshot` aslinya dan tidak terpengaruh perubahan konfigurasi karyawan berikutnya.
  * Job baru selalu mengambil konfigurasi terbaru dari database.
  * Jika fallback manual disetujui untuk 1 job gagal (Milestone `3.8`), perpindahan ke `api_3tier` hanya berlaku untuk job tersebut (terhubung via `fallback_parent_job_id`) tanpa mengubah konfigurasi default karyawan.
* **Penanganan Kondisi Khusus (`PLANNED DESIGN`):**
  1. *Konfigurasi belum ada:* gunakan baseline default server dengan indikator di UI.
  2. *Model tersimpan tidak lagi tersedia di katalog `agy models`:* tandai peringatan di UI dan blokir enqueue job baru sampai pemilik memilih model valid (tanpa penggantian model diam-diam).
  3. *Antigravity dipilih saat Local Worker offline:* job tetap masuk antrean (`WAIT`), Web Studio tidak mengambil alih otomatis ke API 3-Tier.
  4. *Gangguan API 3-Tier:* fallback internal `Gemini → Groq → OpenRouter` pada `router.ts` tetap berjalan utuh tanpa perombakan.
  5. *Ganti provider saat job `queued` / ganti model saat job `running`:* job aktif/antre tetap memakai `config_snapshot` awalnya; konfigurasi baru hanya berlaku untuk job berikutnya.
* **Batasan yang Belum Terverifikasi (`UNVERIFIED` / `NEEDS CONFIRMATION`):**
  * Pemilihan model default final untuk masing-masing dari 4 karyawan (`NEEDS CONFIRMATION`).
  * Apakah `api_3tier` cukup menggunakan mode `"auto"` (mengikuti model env per tier) atau perlu override model spesifik per karyawan di `router.ts` (`NEEDS CONFIRMATION`).
  * Format tabel/storage katalog sinkronisasi `agy models` & heartbeat status Worker akan dikunci bersama kontrak `worker_jobs` pada Milestone `3.3` (`UNVERIFIED`).

### 12.4 Desain Antrean Job Teks (`public.worker_jobs` — `PLANNED DESIGN — NOT IMPLEMENTED`, Milestone 3.3 Spec)
Integrasi memanfaatkan pola pull-based queue `public.worker_jobs` yang sudah berjalan di Supabase & Local Worker (Migrations `001` & `004`), tanpa mengubah skema database pada Milestone `3.3`.

#### 12.4.1 Skema & Mekanisme Aktual Terverifikasi (`VERIFIED` — Migrations 001 & 004)
* **Kolom `public.worker_jobs`:** `id`, `episode_id` (`uuid not null references public.episodes(id)`), `job_type`, `payload_json`, `status` (`queued | running | completed | failed | cancelled`), `logs`, `locked_by`, `locked_at`, `heartbeat_at`, `attempts`, `max_attempts` (`1..10`, default `3`), `last_error`, `created_at`, `updated_at`.
* **Constraint & Index Eksisting:** `job_type` dibatasi `('yt_dlp', 'audio', 'render')` pada CHECK constraint tabel, RPC `worker_enqueue_job`, dan `ALLOWED_JOB_TYPES` ([worker/src/config.py](../worker/src/config.py)). Partial unique index `worker_jobs_active_episode_type_uniq` pada `(episode_id, job_type) where status in ('queued', 'running')` dan `worker_jobs_running_heartbeat_idx`.
* **Atomic Claim & Heartbeat Eksisting:** `worker_claim_next_job` sudah memakai transaksi tunggal PostgreSQL dengan `FOR UPDATE SKIP LOCKED` (bounded scan `limit 20`), row lock `episodes`, dan klaim kondisional `agent_states` (`where state in ('idle', 'done', 'error', 'waiting_approval')`). `worker_heartbeat_job` hanya memperpanjang lease jika `status = 'running' and locked_by = v_worker_id` (melempar `CONFLICT_LEASE_LOST` bila lease hilang), digerakkan `HeartbeatRunner` (`30s` interval, maks `3` gagal berturut-turut, lease timeout `300s`), dan `worker_recover_stale_jobs` memulihkan job yang lease-nya kedaluwarsa.

#### 12.4.2 Perluasan Kontrak Job Teks (`PLANNED DESIGN — NOT IMPLEMENTED`)
* **Pemisahan Jalur Eksekusi:** `public.worker_jobs` untuk `ai_text` **hanya** menampung job teks yang dieksekusi oleh **Local Worker via Antigravity CLI (`agy`)**. Jalur **`api_3tier`** (`Gemini → Groq → OpenRouter`) tetap dieksekusi langsung oleh **backend Web Studio** ([web/src/lib/ai/router.ts](../web/src/lib/ai/router.ts)) — baik untuk permintaan langsung maupun ketika fallback manual disetujui.
* **Tipe Job (`NEEDS CONFIRMATION`):** Rekomendasi menambah 1 tipe terpadu **`'ai_text'`** (mengunci maksimal 1 job teks aktif per episode melalui partial unique index eksisting) dengan penyelarasan serentak pada CHECK constraint `worker_jobs`, RPC `worker_enqueue_job`, `worker_claim_next_job`, dan `ALLOWED_JOB_TYPES`.
* **Pemisahan Kolom Khusus vs JSON (tanpa menyimpan API key, OAuth token, atau `service_role` key di payload/result):**
  * **Kolom Khusus Baru pada `worker_jobs` (`PLANNED DESIGN`):** `result_json jsonb`, `error_code text` (`auth_required | quota_exceeded | timeout | guardrail_violation | validation_failed | invalid_model | cli_error | lease_expired`), `fallback_eligible boolean` *(false untuk `guardrail_violation`)*, dan **`finalization_key text`** *(disimpan persisten pada baris `worker_jobs` dengan partial unique index `where finalization_key is not null`, terikat pada `job_id`)*; sementara jejak keputusan & eksekusi fallback backend dicatat pada tabel terpisah `public.ai_fallback_executions` (lihat `12.4.5`).
  * **Di dalam `payload_json`:** `employee_id` (`nolan | tifa | rohan | evelyn`), `channel_slug`, `config_snapshot` (`{ schemaVersion: 1, agentId, provider, model, apiTierOrder, capturedAt, sourceConfigUpdatedAt }`), `input_context` (sesuai kontrak input validator), dan `timeout_sec`.
  * **Di dalam `result_json`:** `schema_version`, `provider_used`, `model_used`, `structured_output`, `stream_audit` (`permission_mode`, `tool_events_count`, `tool_done_count`), `usage`, dan `duration_sec`.
* **Validasi Provider, Model, & Snapshot per Jalur:**
  * **Jalur Local Worker (`worker_jobs` `ai_text`):** Memvalidasi `config_snapshot.schemaVersion == 1`, `config_snapshot.provider == "antigravity"`, `agentId` valid (`nolan|tifa|rohan|evelyn`), dan `model` tersedia pada daftar lokal `agy models` (jika tidak → gagal permanen `invalid_model`).
  * **Jalur Backend Web Studio (`api_3tier` langsung atau fallback manual):** Memvalidasi `provider == "api_3tier"`, urutan tier `Gemini → Groq → OpenRouter` (`apiTierOrder`), kesiapan env (`getAiEnvStatus()`), serta kesesuaian model dengan adapter `gemini`/`groq`/`openrouter` di `web/src/lib/ai/env.ts` (**tidak** menerapkan aturan `provider == "antigravity"`).
* **Pemisahan Lifecycle Status:** `worker_jobs.status` dipertahankan sederhana (`queued | running | completed | failed | cancelled`) untuk siklus eksekusi Worker; keputusan & eksekusi fallback backend dilacak pada `public.ai_fallback_executions`; sedangkan approval editorial pemilik tetap menggunakan `public.episodes.status` dan `public.agent_states.state` (`waiting_approval`, `done`, `error`).

#### 12.4.3 Mutual Exclusion Global (`ai_text` ↔ `render`) & Worker Presence (`PLANNED DESIGN — NOT IMPLEMENTED`)
* **Audit Lock Ordering Aktual (`VERIFIED`):** Migration `003` (`studio_acquire_worker_reset_lock()`) menggunakan `pg_advisory_xact_lock(4301001, 1)` sebelum row lock; Migration `004` (`public.worker_claim_next_job`) saat ini menangani klaim seluruh tipe job termasuk `render` tetapi **belum memiliki advisory lock mutual exclusion global**; Migration `005` (`worker_complete_render_job`) menegakkan urutan lock `worker_jobs → episodes → agent_states`.
* **Gerbang Tunggal Mutual Exclusion Global Atomik (`PLANNED DESIGN — NOT IMPLEMENTED`):**
  * **`public.worker_claim_next_job` sebagai satu-satunya gerbang claim bersama** untuk `ai_text` dan `render` (**tidak boleh ada jalur claim alternatif** yang melewati lock ini).
  * Kedua tipe (`ai_text` dan `render`) **wajib** mengambil transaction-scoped PostgreSQL Advisory Lock dengan key bersama **`(4301001, 2)`** (terpisah dari `(4301001, 1)` milik Migration 003) **sebelum** row lock pada `worker_jobs`, `episodes`, atau `agent_states` agar bebas deadlock.
  * Di dalam **satu transaksi yang sama**, `worker_claim_next_job` memeriksa `exists (select 1 from public.worker_jobs where job_type in ('ai_text', 'render') and status = 'running')` lintas seluruh episode/channel dan mengubah status kandidat menjadi `running` secara atomik.
  * **Pelepasan Lock vs Penanda Aktif:** `pg_advisory_xact_lock(4301001, 2)` **dilepaskan otomatis saat transaksi claim commit atau rollback** (tidak ditahan selama CLI/Remotion berjalan); `worker_jobs.status = 'running'` menjadi penanda durabel pekerjaan aktif hingga selesai/gagal/dibatalkan atau dipulihkan `worker_recover_stale_jobs`.
* **Status Local Worker Online/Offline (`PLANNED DESIGN`):** Tabel ringan `public.worker_presence` (`worker_id` PK, `status`: `online | stopping`, `supported_job_types`, `agy_version`, `last_seen_at`, `active_job_id`, `models_synced_at`) diperbarui via RPC heartbeat setiap `30s` dan `stopping` saat shutdown bersih. Worker dinyatakan **`online` hanya jika** `status = 'online'` dan `now() - last_seen_at <= 90s` (`NEEDS CONFIRMATION`); jika melewati batas (crash/mati) atau `stopping`, Web Studio menampilkan **`Offline`** dan job Antigravity tetap **`WAIT`** (`queued`).

#### 12.4.4 Autentikasi & Otorisasi Local Worker (`NEEDS CONFIRMATION`)
* **Kondisi Aktual (`VERIFIED`):** Local Worker saat ini memakai `SUPABASE_SECRET_KEY` (`service_role`, fallback `SUPABASE_SERVICE_ROLE_KEY`) di `worker/.env` (gitignored, diredaksi di log). **Penggunaan `service_role` lokal untuk integrasi Antigravity belum dianggap disetujui oleh pemilik.**
* **Perbandingan 3 Opsi:**
  1. **Opsi 1 — `service_role` di Local Worker:** *Kompleksitas rendah* (sudah dipakai Milestone 2.1–2.3), tetapi memiliki *blast radius* penuh ke seluruh tabel & Storage jika laptop/`worker/.env` dikompromikan, dan rotasi key berdampak ke semua pemakai key yang sama.
  2. **Opsi 2 — Supabase Auth / Custom JWT + RLS Sempit + `SECURITY DEFINER` RPC:** Least-privilege di level DB, tetapi menambah kompleksitas manajemen sesi/refresh token di Python Worker dan mengharuskan audit ketat `SECURITY DEFINER` (berbeda dari seluruh RPC eksisting yang memakai `SECURITY INVOKER`).
  3. **Opsi 3 — Web Studio Proxy API (`/api/worker/*`) + `WORKER_API_TOKEN` Khusus (Direkomendasikan untuk Least-Privilege):** Laptop tidak pernah menyimpan `SUPABASE_SECRET_KEY`; rotasi token independen dari Supabase; backend Next.js langsung menegakkan otorisasi job, verifikasi lease, dan validasi final `validators.ts` sebelum menulis ke Supabase. *Trade-off:* menambah hop Vercel serverless dan batas durasi/payload fungsi.
* **Status:** **`NEEDS CONFIRMATION`** — menunggu keputusan eksplisit pemilik sebelum implementasi; tidak ada kredensial baru yang dibuat.

#### 12.4.5 Finalisasi Atomik, Persistensi `finalization_key`, Recovery & Retry Fallback (`PLANNED DESIGN — NOT IMPLEMENTED`)
* **Alur Finalisasi Atomik 7 Langkah & Persistensi `finalization_key`:**
  * PostgreSQL **tidak** menjalankan validator TypeScript secara langsung; validasi skema dilakukan di backend Next.js sebelum transaksi finalisasi DB (mengikuti pola Migration `005` `worker_complete_render_job`, urutan lock `worker_jobs → episodes → agent_states`).
  * **`finalization_key` Persisten di Database:** Disimpan pada kolom `public.worker_jobs.finalization_key` (terikat 1-ke-1 pada `job_id`, mis. `<job_id>:attempt:<n>` atau UUID per percobaan) dengan partial unique index `where finalization_key is not null` untuk menjamin keunikan & mencegah penulisan ganda.
  1. **Pengiriman Worker:** Local Worker mengirim `job_id`, `worker_id`, `finalization_key`, audit `stream-json`, dan `structured_output` setelah *sanity check* JSON awal *(tidak menggantikan validator TypeScript)*.
  2. **Verifikasi Lease & Idempotency (Backend):** Backend memeriksa status `worker_jobs`:
     * `status = 'running'` & `locked_by = worker_id` → lanjut ke langkah 3.
     * `status = 'completed'` & **`finalization_key` sama** → kembalikan sukses idempoten tanpa menulis ulang `episodes`/approval.
     * `status = 'completed'` & **`finalization_key` berbeda** → tolak dengan `409 CONFLICT_ALREADY_FINALIZED` (mencegah penulisan/approval ganda dari Worker stale atau pengiriman duplikat).
     * Lease hilang / `locked_by` tidak cocok → tolak dengan `409 CONFLICT_LEASE_LOST`.
  3. **Validasi Final TypeScript (Backend):** Backend menjalankan validator resmi di [validators.ts](../web/src/lib/ai/contracts/validators.ts). Output tidak valid ditolak dan tidak menyentuh `episodes` atau approval.
  4. **Pemanggilan RPC Finalisasi:** Hanya jika lolos `validators.ts`, backend memanggil RPC atomik `worker_complete_text_job(p_job_id, p_worker_id, p_finalization_key, p_validated_output, p_result_json)`.
  5. **Transaksi Tunggal PostgreSQL:** Dalam satu transaksi, DB mengunci `worker_jobs` (`FOR UPDATE`), memverifikasi ulang lease aktif (atau kondisi idempoten `completed` + `finalization_key` sama; menolak jika `finalization_key` berbeda), menulis `status = 'completed'` & `finalization_key` secara persisten, melepas lease, menyimpan `result_json`, memperbarui `episodes` / `ideas_ledger`, dan memperbarui `agent_states`.
  6. **Rollback Menyeluruh:** Jika satu saja pengecekan/pembaruan gagal (termasuk *race* lease kedaluwarsa di antara langkah 2 dan 5), seluruh transaksi **rollback** — hasil dari lease hilang mustahil masuk ke `episodes` atau approval.
  7. **Request Berulang:** Retry jaringan dengan `job_id` + `finalization_key` sama bersifat idempoten penuh tanpa duplikasi output/approval.
* **Arsitektur, Idempotency, Fencing Token, & Crash Recovery Fallback Manual (`public.ai_fallback_executions`):**
  * **Tabel Terpisah yang Direkomendasikan:** `public.ai_fallback_executions` (`id`, `source_job_id` FK → `worker_jobs.id`, `attempt_number`, **`execution_token`** `uuid NOT NULL UNIQUE` *[fencing token persisten yang selalu berubah pada setiap percobaan baru]*, `idempotency_key` `UNIQUE`, `decision`: `approved | rejected`, `status`: `running | completed | failed | rejected`, `started_at`, `lease_expires_at`, `provider_used`, `model_used`, `result_json`, `error_message`, `created_at`, `completed_at`, + partial unique index pada `source_job_id where status in ('running', 'completed')`). `worker_jobs` tetap murni milik Local Worker, sedangkan output final tetap ditulis hanya sekali ke `episodes` / `ideas_ledger`.
  * **Pemisahan Peran `idempotency_key` vs `execution_token`:**
    * **`idempotency_key`** (dari klien per keputusan pemilik): mengenali permintaan ulang dari klien (klik ganda / retry pasca-timeout HTTP) agar tidak membuat eksekusi baru untuk keputusan yang sama.
    * **`execution_token`** (dibangkitkan & disimpan persisten oleh DB per baris percobaan): bertindak sebagai **fencing token** yang memverifikasi apakah eksekusi backend masih memegang lease aktif saat hendak memfinalisasi hasil; token aktif tunggal per `source_job_id` ditegakkan oleh `status = 'running'` + partial unique index `where status in ('running', 'completed')`.
  * **Validasi Fencing Token & Lease Atomik Sebelum Finalisasi:** Setelah memperoleh lock secara berurutan (`public.worker_jobs (id = p_source_job_id) FOR UPDATE` → `public.ai_fallback_executions FOR UPDATE`), RPC finalisasi fallback menerima `(p_source_job_id, p_execution_token, p_validated_output)` dan memverifikasi **seluruh 3 kondisi** dalam **satu transaksi PostgreSQL**:
    1. `status = 'running'`
    2. `execution_token = p_execution_token`
    3. `lease_expires_at > clock_timestamp()`
    Jika salah satu gagal, finalisasi ditolak dan seluruh transaksi rollback (nol penulisan ke `episodes`, tidak mengubah percobaan baru, tidak menggandakan approval) dengan error yang dapat dibedakan: `409 CONFLICT_STALE_EXECUTION_TOKEN` (jika `status <> 'running'` atau token tidak cocok) atau `409 CONFLICT_EXECUTION_LEASE_EXPIRED` (jika token cocok namun lease sudah kedaluwarsa).
  * **Mekanisme Lease Renewal (`PLANNED DESIGN`):** Ketika proses backend masih aktif menunggu respons `router.ts`, backend dapat memanggil RPC perpanjangan lease (mis. `studio_renew_fallback_lease(p_source_job_id, p_execution_token)`) yang: (a) mengunci `worker_jobs` lalu `ai_fallback_executions` (`FOR UPDATE`), (b) memverifikasi `status = 'running'`, `execution_token = p_execution_token`, dan `lease_expires_at > clock_timestamp()`, (c) memperpanjang `lease_expires_at = clock_timestamp() + <lease_duration>` dengan tetap tunduk pada batas maksimum total waktu eksekusi, serta (d) menolak renewal (`CONFLICT_STALE_EXECUTION_TOKEN` / `CONFLICT_EXECUTION_LEASE_EXPIRED`) bila token sudah tidak aktif, lease telah kedaluwarsa, atau batas maksimum eksekusi tercapai. **Renewal bukan izin memperpanjang lease tanpa batas**; durasi lease, interval heartbeat/renewal, dan batas maksimum total eksekusi tetap **`NEEDS CONFIRMATION`**.
  * **Idempotency, Stale Execution, & Race Condition (Acuan Waktu DB Aktual `clock_timestamp()`):**
    * *Perbedaan `clock_timestamp()` vs `now()` untuk lease:* Di PostgreSQL, `now()` tetap membeku pada waktu awal transaksi meskipun transaksi sempat menunggu antrean lock `FOR UPDATE`, sehingga **tidak boleh** dipakai sebagai satu-satunya acuan keabsahan lease. Seluruh evaluasi dan perpanjangan lease (`lease_expires_at > clock_timestamp()`, `clock_timestamp() >= lease_expires_at`, dan penetapan `lease_expires_at`) **wajib menggunakan `clock_timestamp()`** yang dievaluasi **setelah** lock `FOR UPDATE` diperoleh.
    * *Timeout HTTP klien:* Klien putus sementara backend mungkin masih `running` atau sudah `completed`. Request ulang dengan `idempotency_key` sama memeriksa status tersimpan terlebih dahulu: jika `completed` kembalikan hasil tanpa generasi ulang; jika masih `running` (`lease_expires_at > clock_timestamp()`) kembalikan status *in-progress* tanpa memicu generasi kedua.
    * *Stale execution & rotasi token:* Melewati `lease_expires_at` (`clock_timestamp() >= lease_expires_at`, durasi `NEEDS CONFIRMATION`) **tidak** otomatis berarti panggilan provider lama berhenti. Sebelum percobaan baru diizinkan, transaksi recovery menandai baris lama `status = 'failed'` (`backend_execution_stale_or_crashed`) secara atomik setelah memastikan hasil belum tersimpan di `episodes`/`ai_fallback_executions`; persetujuan baru pemilik kemudian membuat baris baru dengan `attempt_number + 1` dan **`execution_token` baru**. Proses lama yang selesai belakangan otomatis ditolak oleh cek `execution_token` / `lease_expires_at`.
    * *Urutan lock anti-race condition:* Baik finalisasi fallback lama, lease renewal, maupun recovery/pembuatan percobaan baru **wajib mengunci baris induk `public.worker_jobs (id = p_source_job_id)` dengan `FOR UPDATE` terlebih dahulu**, lalu `public.ai_fallback_executions` (`FOR UPDATE`), lalu `public.episodes → public.agent_states` (khusus finalisasi). Hanya satu operasi yang menang: bila finalisasi lama menang dulu (sebelum `lease_expires_at`), recovery/percobaan baru melihat status sudah `completed` dan berhenti; bila recovery menang dulu (atau lease sudah melewati `clock_timestamp()`), token lama hangus dan finalisasi/renewal lama ditolak (`CONFLICT_STALE_EXECUTION_TOKEN` / `CONFLICT_EXECUTION_LEASE_EXPIRED`). Mustahil dua percobaan menyimpan hasil untuk `source_job_id` yang sama.
    * *Kegagalan provider & batasan jujur crash:* Kegagalan terkonfirmasi `router.ts` (`ALL_PROVIDERS_FAILED`) langsung dicatat `failed` tanpa penulisan parsial ke `episodes`. Jika provider API 3-Tier (`Gemini`/`Groq`/`OpenRouter`) sebenarnya telah menyelesaikan generasi tetapi backend crash sebelum menulis ke DB, **hasil yang hilang tersebut tidak dapat dipulihkan otomatis** karena provider tidak menyediakan pengambilan ulang berbasis idempotency key; status dicatat `failed` dan **memerlukan persetujuan eksplisit pemilik** sebelum eksekusi ulang.
* **Kebijakan Retry Fallback (`MANUAL` & Terbatas):**
  * Setelah satu percobaan fallback berstatus `failed` terkonfirmasi, **fallback ulang diperbolehkan tetapi TIDAK PERNAH otomatis**: wajib melalui **persetujuan eksplisit pemilik yang baru** dengan `idempotency_key` baru.
  * Setiap percobaan fallback dicatat sebagai baris baru dengan `id`, `attempt_number`, `idempotency_key`, dan riwayat sendiri pada `public.ai_fallback_executions`, dibatasi oleh batas percobaan maksimum per `source_job_id` *(mis. maks `2–3×`, `NEEDS CONFIRMATION`)*, sementara partial unique index tetap memastikan maksimal 1 eksekusi `running`/`completed` per job induk.
* **Pemisahan Tegas Retry Teknis vs Fallback Provider:**
  * **Retry Teknis Worker** (`attempts < max_attempts`, provider & `config_snapshot` sama): hanya untuk kegagalan sementara (`timeout`, `cli_error` transient, `lease_expired`).
  * **Output Invalid (`validation_failed`):** Maksimal `0×` atau `1×` retry terbatas (`NEEDS CONFIRMATION`) hanya sebelum penulisan ke `episodes`.
  * **Larangan Retry Berulang & Larangan Fallback Otomatis:** `auth_required` dan `quota_exceeded` tidak di-retry berulang; `guardrail_violation` tidak di-retry dan tidak dialihkan otomatis ke provider lain (`fallback_eligible = false`, wajib tinjauan pemilik).

### 12.5 Timeout, Retry, Lease, & Cleanup
* **Timeout Berlapis:** `--print-timeout` pada CLI (catatan benchmark Tahap 2C: timer dimulai setelah cold-start CLI ~`4.3s`, menghasilkan exit code `3` / `DEADLINE_EXCEEDED`), dibungkus **outer timeout Python** di Local Worker dan penghentian pohon proses via `taskkill /PID <pid> /T /F`.
* **Helper Process (`VERIFIED` dari Benchmark Tahap 2C):** Pengujian menunjukkan cold-start `agy` memunculkan 1 child helper daemon sementara (`agy.exe`, ~`119.45 MB` RSS) yang bertahan >`3` detik setelah proses utama selesai sebelum keluar otomatis saat idle. Oleh karena itu, **cleanup instan 100% terhadap helper process tidak diklaim terjamin**; Worker harus memperhitungkan overhead memori sementara ini dan **melarang** eksekusi paralel bersama render berat Ekko.
* **Lease & Retry Terbatas:** Lease timeout + heartbeat (`worker_heartbeat_job` & `worker_recover_stale_jobs`) mencegah job terkunci permanen bila laptop mati mendadak. Retry hanya diterapkan secara **terbatas** (`attempts < max_attempts`, tanpa retry tak terbatas) untuk kegagalan sementara (mis. network/transient timeout), dan **tidak** me-retry otomatis untuk `auth_required`, `guardrail_violation`, atau error permanen.

### 12.6 Keputusan Fallback Final (`MANUAL` & `WAIT`)
Keputusan pemilik berikut bersifat final dan **tidak boleh diubah menjadi fallback otomatis**:
1. **Fallback Provider: `MANUAL`:**
   * Saat Antigravity gagal, kuota habis, atau mengalami gangguan: sistem mengklasifikasikan penyebab error dan menampilkannya kepada pemilik di Web Studio.
   * Pemilik harus memberikan **persetujuan eksplisit** sebelum job dialihkan ke `api_3tier` (`Gemini → Groq → OpenRouter`). Jika ditolak, tidak ada perpindahan provider.
   * Keputusan persetujuan fallback wajib dicatat dan terhubung dengan ID job awal.
   * **Batasan Guardrail:** Pelanggaran guardrail (seperti deteksi event `step_type: "tool"` berstatus `state: "DONE"`) **tidak boleh** menawarkan perpindahan provider otomatis; kasus tersebut wajib ditinjau pemilik terlebih dahulu.
2. **Local Worker Offline: `WAIT`:**
   * Jika Local Worker tidak aktif, job Antigravity **tetap menunggu (`queued`)**. Web Studio **tidak** mengambil alih job tersebut secara otomatis ke API 3-Tier.
   * Saat Local Worker kembali aktif, job yang masih valid akan diklaim dan diproses. Web Studio menampilkan status aktif/tidaknya Local Worker.
3. **Pencegahan Duplikasi Eksekusi:**
   * Ketika pemilik menyetujui fallback manual ke API 3-Tier, sistem wajib menggunakan **atomic transition / claim guard** di database (mis. membatalkan/mengunci baris job Worker secara atomik sebelum menjalankan jalur API 3-Tier) agar satu job tidak pernah diproses bersamaan oleh Local Worker dan Web Studio.

### 12.7 Validasi Output & Alur Approval (`web/src/lib/ai/contracts/validators.ts`)
Seluruh output dari Antigravity CLI **wajib** tunduk pada kontrak validator aktual CurioHouse tanpa membuat skema output tandingan:
1. Output `stream-json` CLI diterima dan diperiksa integritas JSON serta audit zero-tool (`step_type: "tool"` `DONE` = tolak).
2. Payload `structured_output` (atau ekstraksi JSON sesuai aturan `parseJsonFromModelText()`) divalidasi ulang melalui fungsi validator resmi di [validators.ts](../web/src/lib/ai/contracts/validators.ts):
   * **Nolan:** `validateNolanOutput()` (3–5 ide, cek duplikat terhadap `ideas_ledger`, aturan `hasProvidedSource`).
   * **Tifa:** `validateTifaOutput()` (3 hook `A`/`B`/`C`, skor `0–100`, 1 pemenang cocok dengan `selectedHookLabel`, durasi target, `fullScript`).
   * **Rohan:** `validateRohanOutput()` (3–60 scene, `timeRange` `MM:SS-MM:SS`, `durationSec` 1–3s, `allowedCharacters`, sanitasi opsional `cameraPlan` khusus Distriklol via `sanitizeRohanCameraPlan()`).
   * **Evelyn:** `validateEvelynOutput()` (4 platform: `youtubeShorts` + `seoTitle`, `tiktok`, `instagramReels`, `facebookReels`) + serialisasi `toSerializedPlatformCaptions()`.
3. Hanya output yang lolos validasi yang boleh disimpan dan diteruskan ke alur approval pemilik di Web Studio; output tidak valid **wajib ditolak** dan tidak pernah dianggap siap pakai.

### 12.8 Rencana Milestone Integrasi Antigravity CLI Bridge (`PLANNED`)
Seluruh milestone di bawah berstatus rencana (`PLANNED`) kecuali `3.1` (spesifikasi Blueprint ini):
* **Milestone `3.1`** — Pembaruan Blueprint dan spesifikasi teknis Antigravity CLI Bridge *(dokumen ini)*.
* **Milestone `3.2`** — Provider configuration per karyawan (`Nolan`, `Tifa`, `Rohan`, `Evelyn`: default + override manual).
* **Milestone `3.3`** — Kontrak job teks Web ↔ Local Worker (`worker_jobs`, snapshot konfigurasi, status Worker).
* **Milestone `3.4`** — Prototype Antigravity CLI Bridge (`agy` v1.5.14 runner + session `--settings` + `stream-json`).
* **Milestone `3.5`** — Integrasi CLI Bridge dengan Local Worker (`WorkerPoller` & `JobDispatcher`).
* **Milestone `3.6`** — Timeout berlapis, retry terbatas, fail-closed audit stream, dan process-tree cleanup.
* **Milestone `3.7`** — Validasi output via `validators.ts` dan alur approval Web Studio.
* **Milestone `3.8`** — Fallback manual ke API 3-Tier dengan atomic guard anti-duplikasi.
* **Milestone `3.9`** — Pengujian end-to-end terverifikasi.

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
| `v1.4` | 2026-12-04 (Milestone 3.1) | Pembaruan Bagian 12 dari asumsi Python SDK menjadi spesifikasi **Antigravity CLI Bridge (`agy` v1.5.14)** (`PLANNED DESIGN — NOT IMPLEMENTED`): konteks host & risk acceptance isolasi, guardrail CLI & Worker + peringatan keamanan `search_web`, desain dual-provider & snapshot konfigurasi per karyawan (`Nolan`/`Tifa`/`Rohan`/`Evelyn`), rancangan kontrak antrean teks `worker_jobs`, timeout/retry/cleanup & catatan helper daemon, keputusan fallback `MANUAL` & Worker offline `WAIT`, validasi ulang via `validators.ts`, serta roadmap Milestone `3.1`–`3.9`. |
| `v1.5` | 2026-12-04 (Milestone 3.2) | Perluasan Subbagian 12.3 (`PLANNED DESIGN — NOT IMPLEMENTED`): struktur penyimpanan konfigurasi provider/model per karyawan (`public.agent_ai_configs`), katalog model (`agy models` tersinkronisasi via Local Worker vs `web/src/lib/ai/env.ts` untuk API 3-Tier), rancangan UI di `InspectionPanel.tsx`, skema immutable `config_snapshot` per job, penanganan 7 kondisi khusus, serta daftar keputusan `NEEDS CONFIRMATION` / `UNVERIFIED`. |
| `v1.6` | 2026-12-04 (Milestone 3.3) | Perluasan Subbagian 12.4 (`PLANNED DESIGN — NOT IMPLEMENTED`): audit skema `worker_jobs` & RPC Migration 004, rancangan kontrak job teks `'ai_text'` (pemisahan kolom khusus vs `payload_json`/`result_json`), pemisahan lifecycle status eksekusi/fallback/approval, atomic claim + serial guard vs Ekko, rancangan `public.worker_presence` (`online/offline`), evaluasi 3 opsi autentikasi least-privilege Worker, serta alur atomic fallback manual & kebijakan retry. |
| `v1.7` | 2026-12-04 (Milestone 3.3 Rev) | Revisi terarah Subbagian 12.4 (`PLANNED DESIGN — NOT IMPLEMENTED`): pemisahan eksekusi `api_3tier` fallback di backend Web Studio (`router.ts`) dengan single source of truth pada job asal (bukan baris `worker_jobs` baru), mutual exclusion global atomik `ai_text` ↔ `render` via `pg_advisory_xact_lock`, validasi provider/snapshot terpisah per jalur eksekusi, penegasan autentikasi Worker berstatus `NEEDS CONFIRMATION` tanpa asumsi persetujuan `service_role`, pembagian tanggung jawab validasi 3 lapis (Worker sanity check → Web Studio `validators.ts` + lease guard → DB), serta pemisahan tegas retry teknis vs fallback provider. |
| `v1.8` | 2026-12-04 (Milestone 3.3 Rev 2) | Revisi lanjutan terbatas Subbagian 12.4 (`PLANNED DESIGN — NOT IMPLEMENTED`): audit lock ordering Migrations 003–005 & kewajiban key advisory lock bersama `(4301001, 2)` pada kedua jalur claim `ai_text` dan `render`, tabel terpisah `public.ai_fallback_executions` dengan `idempotency_key` unik & rekonsiliasi timeout HTTP, serta alur finalisasi atomik 7 langkah yang memisahkan validasi TypeScript (`validators.ts`) dari transaksi tunggal PostgreSQL dan mendukung idempotency via `finalization_key`. |
| `v1.9` | 2026-12-04 (Milestone 3.3 Final) | Penyempurnaan akhir Subbagian 12.4 (`PLANNED DESIGN — NOT IMPLEMENTED`): penegasan `public.worker_claim_next_job` sebagai satu-satunya gerbang mutual exclusion `(4301001, 2)` bagi `ai_text` dan `render` tanpa jalur claim alternatif, mekanisme execution lease (`started_at`/`lease_expires_at`) & recovery crash backend pada `public.ai_fallback_executions` (termasuk batasan jujur kehilangan output saat crash), persistensi `finalization_key` pada `worker_jobs` dengan partial unique index (penanganan key sama vs berbeda), serta kebijakan retry fallback manual terbatas dengan `attempt_number` & `idempotency_key` baru. |
| `v1.10` | 2026-12-04 (Milestone 3.3 Fencing) | Penambahan mekanisme **fencing token (`execution_token`)** pada `public.ai_fallback_executions` di Subbagian `12.4.5` (`PLANNED DESIGN — NOT IMPLEMENTED`): rotasi token persisten per percobaan, validasi token atomik sebelum finalisasi, acuan waktu database `now()`, urutan lock anti-race condition (`worker_jobs FOR UPDATE → ai_fallback_executions FOR UPDATE → episodes → agent_states`), serta pemisahan tegas peran `idempotency_key` (deduplikasi request klien) vs `execution_token` (fencing lease eksekusi). |
| `v1.11` | 2026-12-04 (Milestone 3.3 Lease Clock) | Penyempurnaan akhir Subbagian `12.4.5` (`PLANNED DESIGN — NOT IMPLEMENTED`): penggantian acuan evaluasi lease dari `now()` ke `clock_timestamp()` setelah lock `FOR UPDATE` diperoleh, pengetatan 3 syarat validasi finalisasi (`status = 'running'`, `execution_token` cocok, `lease_expires_at > clock_timestamp()`) dengan error terpisah (`CONFLICT_STALE_EXECUTION_TOKEN` vs `CONFLICT_EXECUTION_LEASE_EXPIRED`), serta penambahan desain RPC lease renewal terbatas (`studio_renew_fallback_lease`). |
