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
5. **`worker_jobs`**: Antrean tugas untuk laptop worker (`id`, `episode_id`, `job_type`: `yt_dlp | audio | render`, `payload_json`, `status`, `logs`, `created_at`).
6. **Transactional RPCs (`service_role` only, Migration 003)**: `studio_start_mission`, `studio_approve_episode`, `studio_request_revision`, dan `studio_reset_agents_idle` untuk menjamin atomicity lintas tabel dan mencegah race condition.

*Skema SQL *version-controlled*, kebijakan RLS default-deny, seed fondasi, dan panduan eksekusi tersedia di `supabase/migrations/`, `supabase/seed.sql`, serta [docs/SUPABASE_SETUP.md](./SUPABASE_SETUP.md).*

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

## 10. Distriklol Cinematic 3D Comedy Camera System (`PLANNED DESIGN`) & Batas Arsitektur LunaVault

> **Hubungan Dokumen:** Kebutuhan produk dan *acceptance criteria* ditetapkan di [docs/PRD.md](./PRD.md) (Bagian 7). Bagian ini menetapkan rancangan arsitektur teknis, alur data, kontrak storyboard, backward compatibility, dan strategi pengujian. **Status: `PLANNED DESIGN` (belum diimplementasikan).**

### 10.1 Kondisi Aktual Terverifikasi (`VERIFIED CURRENT BEHAVIOR`)
Berdasarkan audit source code saat ini:
* [video/src/shared/camera.ts](../video/src/shared/camera.ts) menyediakan 8 preset linear (`static`, `close_up`, `medium_shot`, `wide_shot`, `slow_zoom_in`, `slow_zoom_out`, `pan_left`, `pan_right`) dengan rentang kecil (`scale 0.96..1.12`, `translateX ±2%`, `translateY -2%..0%`), tanpa easing, *hold*, *snap zoom*, atau *shake*.
* [video/src/distriklol/scene/sceneConfig.ts](../video/src/distriklol/scene/sceneConfig.ts) (`computeDistriklolCameraRig`) memetakan `CameraTransformState` ke kamera perspektif Three.js (`BASE_CAMERA_POSITION = [0, 2.15, 7.6]`, `BASE_CAMERA_LOOK_AT = [0, 1.35, -1.5]`, `FOV = 40°`) secara sinkron di `DistriklolScene3D.tsx` (`useLayoutEffect`, deterministik tanpa `useFrame` delta time).
* [video/src/distriklol/components/CharacterPuppetLayer.tsx](../video/src/distriklol/components/CharacterPuppetLayer.tsx) merender SVG karakter (`displayHeight = 880px`, `bottom = 310px`, `transformOrigin = 50% 94%`) **hanya** menggunakan `puppetMotion` — **belum menerima `cameraTransform`**, sehingga karakter tidak ikut terskala/bergeser bersama kamera 3D.
* [video/src/contracts.ts](../video/src/contracts.ts) & [worker/src/ekko/contracts.py](../worker/src/ekko/contracts.py) mengunci `render_props.json` pada `schemaVersion: 1` dengan field wajib `camera: string` per scene.

### 10.2 Arsitektur Target Distriklol (`PLANNED DESIGN`)
1. **Single-Source Deterministic Camera Evaluator (`video/src/distriklol/camera/`):**
   * Menghitung state kamera per `(frame, fps, sceneProgress, sceneDurationSec, cameraPlan | legacyCamera)` secara murni (*pure function*, nol `Math.random()`, nol wall-clock).
   * Menghasilkan **dua proyeksi tersinkronisasi** dari satu state logis:
     * `rig3D`: `{ position: [x, y, z], lookAt: [x, y, z], fov }` untuk `DistriklolScene3D`.
     * `puppet25D`: `{ scale, translateXPx, translateYPx, rotateDeg }` untuk `CharacterPuppetLayer` dengan rasio parallax terkontrol (karakter bergerak/membesar proporsional terhadap dolly Z & pan X kamera 3D).
2. **Kopling Bayangan & Anti-Clipping:**
   * Transformasi `puppet25D` diterapkan pada container *grounded* yang membungkus karakter **beserta** bayangan kontaknya, sedangkan `puppetMotion` (bounce/tilt) tetap di dalam container karakter agar bayangan tidak pernah lepas dari sepatu.
   * Batas clamping ketat: skala puppet dibatasi `0.88..1.32`, Z kamera `5.2..9.2`, dan pergeseran horizontal/vertikal diklem terhadap margin aman viewport `1080×1920` (mempertimbangkan Top HUD dan zona subtitle).
3. **Mekanisme Pemilihan Gerak (Shot, Hold, & Sub-Beat):**
   * Setiap scene mendukung fase gerak ber-easing (`movementDurationSec` atau rasio) diikuti fase **camera hold** (`holdRatio`) agar dialog terbaca tenang.
   * Dukungan opsional `subBeats[]` memungkinkan 1 scene memiliki transisi framing internal (mis. `medium_shot` → `snap_zoom_in` atau `reaction_shake` saat *punchline*) tanpa memecah aset scene.

### 10.3 Alur Data (Data Flow)
```text
Rohan (web/src/lib/ai/contracts/types.ts)
  └─► episodes.storyboard_json (field wajib `camera: string` + opsional `cameraPlan?`)
        └─► worker/src/ekko/contracts.py (validasi & normalisasi timeline, pertahankan `schemaVersion: 1`)
              └─► render_props.json (`timeline[i].camera` + opsional `timeline[i].cameraPlan`)
                    └─► video/src/distriklol/viewModel.ts
                          ├─► DistriklolScene3D (rig3D: position, lookAt, fov)
                          └─► CharacterPuppetLayer (puppet25D parallax + puppetMotion)
```

### 10.4 Rancangan Kontrak Storyboard (`PLANNED DESIGN`, Backward-Compatible `schemaVersion: 1`)
Field wajib `camera: string` pada `RohanSceneItem` dan `RenderTimelineScene` **tidak diubah**. Ditambahkan objek opsional `cameraPlan?: DistriklolCameraPlan`:
```ts
// PLANNED DESIGN — opsional pada storyboard_json & render_props.json (schemaVersion: 1)
export type DistriklolCameraPreset =
  | "static" | "wide_shot" | "medium_shot" | "close_up"
  | "slow_zoom_in" | "slow_zoom_out" | "pan_left" | "pan_right"
  | "snap_zoom_in" | "reaction_shake" | "off_center_left" | "off_center_right";

export type DistriklolCameraPlan = {
  shotType?: "wide" | "medium" | "close_up" | "reaction";
  preset?: DistriklolCameraPreset;
  target?: "character_center" | "character_face" | "environment_wide" | "left_third" | "right_third";
  movementDurationSec?: number;
  easing?: "linear" | "ease_out_cubic" | "ease_in_out_sine" | "snap_out";
  holdRatio?: number; // 0..1 — porsi akhir scene saat kamera diam stabil
  characterFraming?: "center" | "left" | "right";
  transition?: "hard_cut" | "punch_cut";
  subBeats?: Array<{
    atProgress: number; // 0..1
    preset: DistriklolCameraPreset;
    durationSec?: number;
  }>;
};
```
* **Strategi Migrasi & Fallback Episode Lama:** Tidak diperlukan migrasi database maupun kenaikan `schemaVersion`. Jika `cameraPlan` tidak ada, `null`, atau memiliki nilai tidak valid, validator worker meneruskan/mengabaikannya dengan aman dan `viewModel.ts` otomatis jatuh kembali (*fallback*) ke parsing string `timeline[i].camera` melalui `parseCameraPreset()`.

### 10.5 Pembagian Tanggung Jawab Modul & Batas Arsitektur LunaVault
| Modul / Sistem | Status | Tanggung Jawab |
| :--- | :--- | :--- |
| **Shared Infrastructure** (`video/src/shared/timeline.ts`, `subtitles.ts`, utilitas math/easing murni, `video/src/contracts.ts`) | `IMPLEMENTED` / `PLANNED` (easing) | Resolusi frame/timeline deterministik, sinkronisasi kata, validasi path & `RenderProps` `schemaVersion: 1`. **Tidak** mendikte gaya visual channel. |
| **Distriklol Camera System** (`video/src/distriklol/camera/*`, `sceneConfig.ts`, `DistriklolScene3D.tsx`, `CharacterPuppetLayer.tsx`) | `PLANNED DESIGN` | Cinematic 3D Comedy Camera System (dolly/pan 3D, kopling parallax 2.5D karakter, *hold*, *snap zoom*, *reaction shake*, framing komedi). |
| **LunaVault Motion Graphics System** (`video/src/lunavault/*`) | `DEFERRED FEATURES` | Sistem terpisah khusus *dark documentary motion graphics*: transformasi layer, parallax antar-elemen, pergerakan dokumen bukti, fokus & highlight objek bukti (koran/peta/stempel), animasi tipografi & HUD, transisi komposisi, dan gerak halus *Sang Arsiparis*. **Bukan** turunan preset kamera Distriklol. |

### 10.6 Strategi Pengujian Offline (`PLANNED DESIGN`)
Sebelum render live dilakukan pada tahap implementasi nanti, seluruh logika kamera wajib lulus pengujian offline murni:
1. **Unit test pure-math (`node --test` di `video/`):** Determinisme frame-ke-frame, rentang clamping anti-clipping untuk semua 12 preset, ketepatan fase *camera hold*, transisi `subBeats`, dan konsistensi kopling `rig3D ↔ puppet25D`.
2. **Contract & fallback tests (`worker/tests/` & `video/`):** Episode lama tanpa `cameraPlan` (termasuk fixture Episode `#9001`), `cameraPlan` parsial/invalid, dan validasi `schemaVersion === 1`.
3. **Offline E2E & visual frame spot-check:** Jalankan `EkkoOfflineE2ERealRenderTests` (`concurrency=1`) untuk memverifikasi zero regresi pada Distriklol & LunaVault serta strict FFprobe QA.

---

## 11. Implementation Status & Revision History

* Ringkasan status fitur (`IMPLEMENTED FEATURES`, `VERIFIED CURRENT BEHAVIOR`, `PLANNED DESIGN`, `DEFERRED FEATURES`) mengikuti acuan tunggal pada [docs/PRD.md](./PRD.md) (Bagian 8.1) agar tidak terjadi duplikasi.

### Revision History
| Versi | Tanggal | Ringkasan Perubahan |
| :--- | :--- | :--- |
| `v1.0` | Phase 1A–1D | Blueprint awal arsitektur monorepo, 3-Tier AI Router, skema DB, keamanan, dan desain kanvas HiDPI. |
| `v1.1` | 2026-12-01 (Phase 3.8) | Penambahan Bagian 10 (Distriklol Cinematic 3D Comedy Camera System `PLANNED DESIGN`, kontrak opsional `cameraPlan`, batas arsitektur LunaVault `DEFERRED FEATURES`, strategi pengujian offline) dan Bagian 11 (Revision History). |
