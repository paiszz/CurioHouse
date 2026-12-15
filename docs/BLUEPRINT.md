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
| **Otak AI Default (`ai_text`)** | **Antigravity CLI (`agy`) di Local Worker** (via Web Studio Worker Proxy `/api/worker/*`) | Jalur default serial untuk Riset (Nolan), Naskah (Tifa), Storyboard (Rohan), Caption (Evelyn) dengan model `DEFAULT` | M3.4–3.5D |
| **Manual 3-Tier Fallback** | **Gemini API → Groq API → OpenRouter API** (`router.ts` + `manual-fallback-runner.ts`) | Fallback manual dengan persetujuan eksplisit CEO per attempt (maks 2 attempt/job, nol auto-fallback/retry) | M3.5D |
| **Riset Video/Transkrip** | **`yt-dlp`** (Python CLI di Worker lokal) | Tarik judul/transkrip link YouTube/TikTok untuk bahan riset Nolan | Fase 1 |
| **Audio & Subtitle** | **`Edge-TTS`** (Python) + **`FFmpeg`** | Suara Indonesia natural + *word-level timestamps* otomatis + mixing SFX/BGM (Marika) | Fase 2 |
| **Render Video** | **`Remotion`** + **`Three.js` (`@remotion/three`)** + **`FFmpeg`** | Render MP4 `9:16` untuk `Distriklol` (Hybrid 2.5D) & `LunaVault` (Documentary Collage) (Ekko) | Fase 2 |
| **Auto-Upload Sosmed** | **n8n** + YouTube / Meta (IG & FB) / TikTok API | Penjadwalan & publikasi otomatis multi-platform (Evelyn) | Fase 3 |
| **Upgrade VPS / Pro** | **VPS Linux**, **`9Router`**, **`Whisper`** | Render 24/7 tanpa laptop nyala, gateway LLM lokal, & subtitle untuk suara asli/clone | Fase 4 |

---

## 2. Arsitektur Sistem (HP ↔ Web Studio ↔ Local Worker)

```text
[ HP (PWA) / Desktop Browser (CEO Cookie) ] ──► https://curiohouse.ridwanfaiz.web.id (Vercel)
       │                                               │
       │ (CEO-authenticated SSE /api/studio/stream)    ├─► [ Manual 3-Tier Fallback ]
       │                                               │   (router.ts + manual-fallback-runner.ts)
       ▼                                               │   (Gemini → Groq → OpenRouter · CEO-only)
[ Supabase Cloud (Postgres + RLS + Storage) ] ◄────────┤
       ▲                                               │
       │ (Atomic RPCs via service_role)                │ (Worker Proxy /api/worker/* + WORKER_API_TOKEN)
       │                                               ▼
       └───────────────────────────────► [ Laptop Worker Lokal (Dimulai Manual) ]
                                         ├── Antigravity CLI Bridge : agy (Nolan/Tifa/Rohan/Evelyn · serial · DEFAULT)
                                         ├── Nolan Research Tool    : yt-dlp (tarik transkrip URL)
                                         ├── Marika Audio Engine    : Edge-TTS + FFmpeg (voiceover & mixing)
                                         └── Ekko Render Engine     : Remotion + Three.js (MP4 9:16) → Supabase Storage
```

### Kenapa Dipisah antara Vercel & Worker Lokal?
* **Vercel (Online 24 Jam):** Menjalankan tampilan kantor PWA, CEO Governance UI, SSE projection (`/api/studio/stream`), Worker Proxy API (`/api/worker/*`), serta jalur **Manual 3-Tier Fallback** (`manual-fallback-runner.ts` + `router.ts`) saat disetujui eksplisit oleh CEO.
* **Worker Lokal (Dimulai Manual di Laptop):** Menjalankan jalur default **`ai_text`** melalui **Antigravity CLI (`agy`)** secara serial (dilindungi `heavy_compute` lease & OS mutex agar tidak bentrok dengan render) serta proses berat/CLI (**`yt-dlp`**, **`Edge-TTS`**, **`Remotion`**, **`FFmpeg`**). Ketika Worker offline (melewati threshold **90 detik**), job `ai_text` tetap menunggu (`queued`) tanpa takeover otomatis oleh Web Studio.

---

## 3. Jalur AI Text Default & Sistem Manual 3-Tier Fallback

* **Jalur Default (`ai_text`):** Semua tugas teks (`Nolan`, `Tifa`, `Rohan`, `Evelyn`) diantrekan oleh CEO melalui `POST /api/worker/ai-text/enqueue` dengan immutable snapshot dari [prompts.ts](../web/src/lib/ai/contracts/prompts.ts) (Single Source of Truth) dan model terkunci **`DEFAULT`**, lalu dieksekusi serial oleh Local Worker melalui Antigravity CLI Bridge.
* **Jalur Manual 3-Tier Fallback (`router.ts` + `manual-fallback-runner.ts`):** Hanya aktif ketika job `ai_text` gagal dan CEO memberikan persetujuan eksplisit per attempt melalui `POST /api/studio/ai-text/manual-fallback` (maksimal **2 attempt per job**, tanpa automatic fallback atau automatic retry). Provider dieksekusi secara serial:
  1. **Tier 1:** `GEMINI_API_KEY` (Google AI Studio — *Structured JSON Output*).
  2. **Tier 2:** `GROQ_API_KEY` (Groq — latensi rendah untuk teks/JSON).
  3. **Tier 3:** `OPENROUTER_API_KEY` (OpenRouter — cadangan tier 3).
* **Endpoint Direct Legacy (`/api/ai/{nolan,tifa,rohan,evelyn}`):** Berstatus **`LEGACY — RETAINED, NOT DEFAULT`**. Endpoint dan test suite-nya tetap dipertahankan untuk kompatibilitas, bukan jalur default produksi.

*Catatan: Semua API key dan `WORKER_API_TOKEN` hanya dibaca di sisi **server** (Next.js API Routes / Worker), tidak pernah dikirim ke browser.*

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
5. **`worker_jobs`**: Antrean tugas untuk laptop worker (`id`, `episode_id`, `job_type`: `yt_dlp | audio | render | ai_text`, `payload_json`, `status`: `queued | running | completed | failed | cancelled`, `logs`, `created_at`; diperluas di Migration 004 dengan `locked_by`, `locked_at`, `heartbeat_at`, `attempts`, `max_attempts`, `last_error`, dan partial unique index `worker_jobs_active_episode_type_uniq`; serta diperluas di Migration 006 dengan dukungan `job_type = 'ai_text'` dan kolom tambahan `fencing_token`, `finalized_fencing_token`, `finalized_by_worker_id`, `last_requeued_fencing_token`, `last_requeued_by_worker_id`, `config_snapshot_json`, `fallback_count`, `provider_used`).
6. **Tabel & Sequence Governance (Migrations 006–008 — `IMPLEMENTED & PRODUCTION VERIFIED`):**
   * **`worker_resource_leases` (Migration 006):** Lease sumber daya tunggal (`resource_key = 'heavy_compute'`, `status`: `free | leased | quarantined`, `fencing_token`, `holder_worker_id`, `holder_job_id`, `lease_expires_at`, `quarantine_id`, `quarantine_epoch`, `quarantine_reason`, `quarantined_at`) untuk menjamin mutual exclusion global antara `ai_text` dan `render`.
   * **`worker_quarantine_audit_logs` (Migration 006):** Jejak audit append-only peristiwa quarantine dan manual CEO clear (`id`, `resource_key`, `quarantine_id`, `quarantine_epoch`, `reported_local_id`, `action`, `actor`, `actor_ref`, `reason`, `previous_quarantine_reason`, `fencing_token`, `created_at`).
   * **`worker_presence` (Migration 007):** Status kehadiran Local Worker (`worker_id` PK, `reported_status`, `quarantined`, `last_seen_at`, `updated_at`) dengan evaluasi online/offline server-authoritative (threshold **90 detik**).
   * **`worker_fallback_fencing_seq` (Migration 008):** Sequence monotonik untuk fencing token setiap attempt Manual 3-Tier Fallback.
   * **`worker_fallback_policy` (Migration 008):** Kebijakan server-controlled (`policy_key = 'manual_3tier'`, `per_provider_timeout_seconds = 15`, `provider_count = 3`, `nominal_http_budget_seconds = 45` generated, `default_lease_ttl_seconds = 120`, `grace_period_seconds = 30`). `service_role` hanya memiliki privilege **`SELECT`** (read-only).
   * **`worker_fallback_attempts` (Migration 008):** Pelacakan atomik & audit percobaan Manual 3-Tier Fallback (`attempt_id`, `job_id`, `episode_id`, `agent_id`, `attempt_number`, `fencing_token`, `idempotency_key`, `ceo_session_ref`, `ceo_approval_reason`, `status`: `claimed | running | draining | completed | failed`, `provider_used`, `provider_termination_state`, `per_provider_timeout_seconds`, `provider_count`, `nominal_http_budget_seconds`, `grace_period_seconds`, `lease_expires_at`, `drain_until`, `error_code`, `error_message`, `result_json`).
7. **Transactional RPCs & Storage (`service_role` only, `SECURITY INVOKER`, `search_path = pg_catalog, public`, Migrations 003–008 — `IMPLEMENTED & PRODUCTION VERIFIED`):**
   * **Migration 003 (Studio RPCs):** `studio_start_mission`, `studio_approve_episode`, `studio_request_revision`, `studio_reset_agents_idle` (+ internal/trigger `set_updated_at`, `studio_acquire_worker_reset_lock`).
   * **Migration 004 (Worker Queue + Private Storage):** `worker_enqueue_job`, `worker_claim_next_job`, `worker_heartbeat_job`, `worker_complete_job`, `worker_fail_job`, `worker_cancel_job`, `worker_recover_stale_jobs`, serta private bucket `curiohouse-media` (`public = false`, batas `100 MB`, allowlist MIME ketat).
   * **Migration 005 (Atomic Render RPC):** `worker_complete_render_job` (diperbarui ke 7 argumen di Migration 006).
   * **Migration 006 (AI Text & Heavy Compute Resource Governance):**
     * `worker_enqueue_job(p_episode_id, p_job_type, p_payload_json, p_channel_slug, p_max_attempts)`
     * `worker_claim_light_job(p_worker_id, p_job_types)` & `worker_claim_next_job(p_worker_id, p_job_types)`
     * `worker_claim_heavy_job(p_worker_id, p_job_types, p_lease_ttl_seconds)`
     * `worker_heartbeat_job(p_job_id, p_worker_id, p_log_line)` & `worker_heartbeat_heavy_job(p_job_id, p_worker_id, p_fencing_token, p_lease_ttl_seconds, p_log_line)`
     * `worker_complete_job(...)`, `worker_complete_render_job(p_job_id, p_worker_id, p_fencing_token, p_video_url, p_process_confirmed_stopped, p_result_json, p_log_line)`, `worker_complete_ai_text_job(p_job_id, p_worker_id, p_fencing_token, p_result_json, p_process_confirmed_stopped, p_provider_used, p_log_line)`
     * `worker_fail_job(...)`, `worker_fail_heavy_job(p_job_id, p_worker_id, p_fencing_token, p_error, p_error_code, p_retryable, p_process_confirmed_stopped, p_log_line)`, `worker_cancel_job(...)`, `worker_recover_stale_jobs(p_lease_timeout_seconds)`
     * `worker_report_quarantine(p_worker_id, p_quarantine_id, p_reason, p_fencing_token)`, `studio_clear_quarantine(p_expected_quarantine_id, p_expected_epoch, p_reason, p_confirmed_processes_stopped, p_ceo_session_ref)`, `worker_get_job_finalization_status(p_job_id, p_worker_id, p_fencing_token)`
     * Pembaruan `studio_approve_episode`, `studio_request_revision`, `studio_reset_agents_idle`.
   * **Migration 007 (Atomic AI Text Domain Complete & Worker Presence):**
     * `worker_report_presence(p_worker_id, p_status, p_quarantined)`
     * `worker_get_presence_status(p_worker_id, p_offline_threshold_seconds)` *(default 90 detik)*
     * `worker_complete_ai_text_job_atomic(p_job_id, p_worker_id, p_fencing_token, p_result_json, p_domain_payload_json, p_process_confirmed_stopped, p_provider_used, p_log_line)`
   * **Migration 008 (Manual 3-Tier Fallback Governance — 6 RPCs):**
     1. `studio_claim_manual_fallback(p_job_id, p_idempotency_key, p_ceo_fallback_approved, p_ceo_session_ref, p_reason, p_lease_ttl_seconds)`
     2. `studio_mark_manual_fallback_running(p_attempt_id, p_job_id, p_fencing_token, p_idempotency_key)`
     3. `studio_renew_manual_fallback_lease(p_attempt_id, p_job_id, p_fencing_token, p_lease_ttl_seconds)`
     4. `studio_complete_manual_fallback_atomic(p_attempt_id, p_job_id, p_fencing_token, p_idempotency_key, p_provider_used, p_result_json, p_domain_payload_json)`
     5. `studio_fail_manual_fallback_attempt(p_attempt_id, p_job_id, p_fencing_token, p_idempotency_key, p_error_code, p_error_message, p_provider_termination_confirmed)`
     6. `studio_recover_stale_manual_fallbacks()`

*Skema SQL *version-controlled* (8 file migrasi `001`–`008`), kebijakan RLS default-deny, seed fondasi, dan panduan eksekusi tersedia di `supabase/migrations/`, `supabase/seed.sql`, serta [docs/SUPABASE_SETUP.md](./SUPABASE_SETUP.md). Seluruh Migrations 001–008 telah diterapkan dan diverifikasi di Supabase Production (`IMPLEMENTED & PRODUCTION VERIFIED`).*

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
* **Pemisahan Autentikasi CEO Cookie vs Worker Bearer Token (`web/src/proxy.ts` & `web/src/lib/worker-auth.ts`):**
  * Seluruh halaman dan endpoint CEO (`/api/studio/*`, `/api/worker/ai-text/enqueue`, `/api/worker/jobs`, `/api/ai/*`) wajib dilindungi sesi CEO PIN/Auth (cookie `HttpOnly`, `Secure`, `SameSite=Lax`). `WORKER_API_TOKEN` ditolak pada seluruh endpoint CEO.
  * Endpoint Worker API Proxy (`/api/worker/ai-text/{claim,heartbeat,complete,fail}`, `/api/worker/quarantine`, `/api/worker/finalization-status`, `/api/worker/presence`) menggunakan autentikasi Bearer token `WORKER_API_TOKEN` melalui `verifyWorkerRequest(request)` dengan timing-safe comparison, header `Cache-Control: no-store`, dan penolakan fail-closed bila token tidak valid/pendek/kosong.
* **Rahasia `.env`:** File `.env` / `.env.local` wajib masuk `.gitignore`. Tidak ada secret, token, password, atau kredensial yang boleh masuk ke repository, respons API, maupun DOM client.
* **Supabase RLS, Least-Privilege Grants, & Atomic RPC Boundary:**
  * *Row Level Security* aktif pada seluruh 10 tabel (`PUBLIC`, `anon`, `authenticated` dicabut akses tabel, sequence, dan `EXECUTE` RPC).
  * Privilege `service_role` dibatasi sesuai kebutuhan (mis. `worker_fallback_policy` hanya `SELECT`; `worker_presence` dan `worker_fallback_attempts` hanya `SELECT, INSERT, UPDATE` tanpa `DELETE`).
  * Seluruh mutasi domain AI Text, Quarantine, dan Manual Fallback **wajib melalui RPC atomik** (nol direct table write dari route handler maupun fallback runner).
* **Anti *Command Injection* (`yt-dlp`, `FFmpeg`, & `agy` CLI):**
  * URL `yt-dlp` divalidasi allowlist domain (`youtube.com`, `youtu.be`, `tiktok.com`, `instagram.com`) dan seluruh CLI dijalankan via argumen array (`execFile` / `spawn` / `subprocess.Popen`), **bukan** shell string concatenation.
* **Rate Limiting:** Rate limiter server-side aktif untuk melindungi endpoint CEO (`/api/studio/ai-text/manual-fallback`, `/recover`, `/api/worker/ai-text/enqueue`, `/api/studio/quarantine/clear`, dan legacy `/api/ai/*`).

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
   * `WORKER_API_TOKEN` *(Bearer token khusus komunikasi Local Worker ↔ Web Studio Worker Proxy `/api/worker/*`)*
   * `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY` *(fallback kompatibilitas: `SUPABASE_SERVICE_ROLE_KEY`)*
   * `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` *(untuk Manual 3-Tier Fallback & endpoint legacy `/api/ai/*`)*
   * *Status Database Production:* Migrations `001`–`008` berstatus **`IMPLEMENTED & PRODUCTION VERIFIED`** di Supabase Production (termasuk rekonsiliasi privilege `service_role` pada `worker_presence`, `worker_fallback_policy`, `worker_fallback_attempts`, dan `worker_fallback_fencing_seq`).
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

## 12. Antigravity CLI Bridge, Resource Governance & Manual 3-Tier Fallback (`IMPLEMENTED` — Milestones 3.4–3.5E)

> **Status:** Milestones `3.4`–`3.5D`: **`IMPLEMENTED`**. Milestone `3.5E`: **`CONDITIONAL PASS — CLOSED WITH LIMITATIONS`** (lihat Subbagian `12.8`). Migrations `006`–`008` **`IMPLEMENTED & PRODUCTION VERIFIED`** di Supabase Production; pemilihan model per karyawan (`agent_ai_configs` / katalog `agy models`) berstatus **`DEFERRED — NOT IMPLEMENTED`**; endpoint direct `/api/ai/{nolan,tifa,rohan,evelyn}` berstatus **`LEGACY — RETAINED, NOT DEFAULT`**.

### 12.1 Keputusan Arsitektur & Konteks Penggunaan (`IMPLEMENTED`)
Jalur default agen teks (`Nolan`, `Tifa`, `Rohan`, `Evelyn`) menggunakan **Antigravity CLI Bridge** (`agy` CLI melalui `subprocess` di Local Worker), bukan `google-antigravity` Python SDK. *(Marika tetap memakai TTS Engine/FFmpeg; Ekko tetap memakai Remotion/Three.js/FFmpeg tanpa LLM)*.

* **Konteks Penggunaan Host & Operasional:**
  * Single-user pada laptop pribadi Windows 11, **Local Worker dimulai manual** oleh Owner, dan seluruh output agen teks wajib melewati **CEO approval gate** di Web Studio.
  * Eksekusi `ai_text` bersifat **serial** dan berbagi sumber daya `heavy_compute` secara eksklusif dengan render Ekko (tidak pernah berjalan bersamaan).
  * Model seluruh agen teks dikunci ke **`DEFAULT`** (`DEFAULT_AI_TEXT_MODEL = "DEFAULT"` di [snapshot-builder.ts](../web/src/lib/ai/snapshot-builder.ts)); [prompts.ts](../web/src/lib/ai/contracts/prompts.ts) menjadi **Single Source of Truth** untuk seluruh prompt.
  * Risiko sisa isolasi host lokal tanpa Docker/VM diterima Owner dengan syarat seluruh guardrail CLI, process containment, dan OS mutex di Bagian 12.2 diterapkan wajib.

### 12.2 Guardrail Wajib CLI, Process Containment & OS Mutex (`IMPLEMENTED` — Milestones 3.4 & 3.5B)
Implementasi pada [worker/src/antigravity/](../worker/src/antigravity/) (`settings_builder.py`, `env_builder.py`, `process_runner.py`, `stream_parser.py`, `bridge.py`), [worker/src/ai_text/](../worker/src/ai_text/) (`handler.py`, `schemas.py`), dan [worker/src/process_containment.py](../worker/src/process_containment.py):
1. **Session `--settings` per job** (`settings_builder.py`): file JSON sementara per sesi dengan `"agentMode": ""`, `"toolPermission": "strict"`, `"allowNonWorkspaceAccess": false`, `"disableSlashCommands": true`, `"useG1Credits": false`, serta `permissions.deny` untuk `read_file(*)`, `write_file(*)`, `command(*)`, `read_url(*)`, `execute_url(*)`, `mcp(*)`.
2. **Isolasi `cwd`, Env & Argumen Aman** (`env_builder.py`, `process_runner.py`, commit `14755f9`): dijalankan via argumen array `subprocess.Popen` (tanpa shell interpolation) di direktori temporary OS kosong per job di luar repository (`%TEMP%\curiohouse-agy-runs`). `build_worker_dispatcher()` di [worker/main.py](../worker/main.py) meneruskan `temp_base_dir=None` kepada `AiTextHandler` agar `AntigravityCliBridge` selalu menggunakan direktori sementara OS di luar repository, sementara `config.temp_root` tetap digunakan untuk Marika dan Ekko.
3. **Output Terstruktur & Fail-Closed Stream Audit** (`stream_parser.py`): wajib `--output-format stream-json`, `--json-schema`, dan `--disable-slash-commands`. Jika ditemukan event `step_type == "tool"` dengan `state == "DONE"`, Worker menolak hasil sebagai pelanggaran guardrail.
4. **Timeout Berlapis, Process Containment & OS Mutex** (`process_containment.py`, `poller.py`): `--print-timeout` + outer timeout Python + Windows Job Object / `taskkill /PID <pid> /T /F` + local OS mutex `heavy_compute` untuk memastikan proses anak benar-benar berhenti (`process_confirmed_stopped`) sebelum melepas lease atau melakukan finalisasi. Jika terminasi proses tidak dapat dikonfirmasi, Worker memicu **`worker_report_quarantine`** untuk mengisolasi `heavy_compute` hingga dibersihkan manual oleh CEO.
5. **Validasi Ulang Output:** Output JSON divalidasi ulang di backend Web Studio melalui [validators.ts](../web/src/lib/ai/contracts/validators.ts) dan [domain-payload.ts](../web/src/lib/ai/domain-payload.ts) sebelum penulisan atomik ke database.

> [!WARNING]
> **Peringatan Keamanan Eksplisit:** Audit empiris (Tahap 2B.4) mencatat bahwa `search_web` pada `agy` dapat tetap berjalan meski `toolPermission: "strict"` aktif, dan audit `stream-json` merupakan deteksi pasca-kejadian. Konfigurasi ini bukan sandbox OS sempurna; seluruh guardrail Worker + validasi backend Web Studio + CEO approval gate tetap wajib dipertahankan.

### 12.3 Model `DEFAULT`, Immutable Snapshot & Deferred Model Selection
* **Implementasi Aktual (`IMPLEMENTED` — `web/src/lib/ai/snapshot-builder.ts`):**
  * Saat CEO memicu `POST /api/worker/ai-text/enqueue`, server membangun immutable `config_snapshot_json` dari [prompts.ts](../web/src/lib/ai/contracts/prompts.ts) dengan `model: "DEFAULT"`, domain context tepercaya dari database, validation options, dan timeout (`generation_timeout_sec: 90`, `startup_timeout_sec: 20`, `outer_timeout_sec: 120`).
  * Client **dilarang** menyisipkan prompt, model, atau konfigurasi snapshot; perubahan prompt di kode tidak mengubah snapshot job yang sudah `queued`/`running`.
* **Endpoint Direct 3-Tier Eksisting (`LEGACY — RETAINED, NOT DEFAULT`):**
  * Endpoint `POST /api/ai/{nolan,tifa,rohan,evelyn}` tetap ada beserta test suite-nya untuk kompatibilitas, namun **bukan jalur default**.
* **Pemilihan Model per Karyawan (`DEFERRED — NOT IMPLEMENTED`):**
  * Rancangan tabel `public.agent_ai_configs` dan sinkronisasi katalog `agy models` ditunda (`DEFERRED — NOT IMPLEMENTED`). Saat ini tidak ada tabel konfigurasi model per karyawan maupun UI pemilihan model; seluruh 4 agen teks menggunakan model `DEFAULT`.

### 12.4 Arsitektur Antrean, Resource Governance, Worker Proxy & Presence (`IMPLEMENTED` — Migrations 006 & 007)

#### 12.4.1 Autentikasi Worker API Proxy (`IMPLEMENTED` — Milestone 3.5C)
* **Opsi 3 (Web Studio Proxy API + `WORKER_API_TOKEN`)** telah dipilih dan diimplementasikan pada [web/src/lib/worker-auth.ts](../web/src/lib/worker-auth.ts), [web/src/proxy.ts](../web/src/proxy.ts), dan [worker/src/worker_api_client.py](../worker/src/worker_api_client.py):
  * **Worker Bearer Token (`WORKER_API_TOKEN`):** `POST /api/worker/ai-text/{claim,heartbeat,complete,fail}`, `POST /api/worker/quarantine`, `GET /api/worker/finalization-status`, `POST /api/worker/presence`.
  * **CEO Cookie Only:** `POST /api/worker/ai-text/enqueue`, `POST /api/studio/quarantine/clear`, `POST /api/studio/ai-text/manual-fallback`, `POST /api/studio/ai-text/manual-fallback/recover`.
  * HTTP `501` dipetakan secara eksplisit sebagai error non-retryable (`WorkerApiNotImplementedError` di `worker_api_client.py`) agar tidak memicu false quarantine.

#### 12.4.2 Heavy Compute Resource Lease, Fencing & Quarantine (`IMPLEMENTED` — Migration 006)
* Mutual exclusion global antara `ai_text` dan `render` ditegakkan secara persisten melalui tabel **`public.worker_resource_leases`** (`resource_key = 'heavy_compute'`, status `free | leased | quarantined`) dengan **`fencing_token`** monotonik (bukan sekadar advisory lock sementara).
* Klaim pekerjaan berat hanya melalui `worker_claim_heavy_job`, heartbeat melalui `worker_heartbeat_heavy_job`, kegagalan melalui `worker_fail_heavy_job`, dan finalisasi AI Text melalui `worker_complete_ai_text_job_atomic` (Migration 007) yang mewajibkan `p_process_confirmed_stopped = true`.
* Apabila terminasi proses anak gagal dikonfirmasi, Worker melaporkan quarantine via `worker_report_quarantine` (tercatat di `worker_quarantine_audit_logs`). Pembersihan quarantine **hanya** dapat dilakukan manual oleh CEO melalui `POST /api/studio/quarantine/clear` → `studio_clear_quarantine` (mencocokkan `expected_quarantine_id`, `expected_epoch`, alasan, konfirmasi proses berhenti, dan `ceo_session_ref` hasil hash SHA-256 server-side).

#### 12.4.3 Worker Presence & Offline Threshold 90 Detik (`IMPLEMENTED` — Migration 007 & Stage 2C Step 2)
* [worker/main.py](../worker/main.py) (commit `07c3d8a`) menghubungkan `WorkerApiClient` menggunakan `config.web_studio_url` dan `config.worker_api_token` ke `WorkerPoller` dengan lifecycle fail-closed (`try/finally: close()`), sehingga heartbeat presence 30 detik, shutdown yang mengubah presence menjadi `offline`, dan heavy AI polling aktif di runtime produksi. Local Worker (`poller.py`, `DEFAULT_PRESENCE_INTERVAL_SEC = 30.0`) melaporkan status berkala (`online` / `busy`, dan `offline` saat shutdown bersih jika tidak ada job aktif) ke `POST /api/worker/presence` → `worker_report_presence` pada tabel `public.worker_presence`.
* `worker_get_presence_status` mengevaluasi `is_online` dan `effective_status` secara **server-authoritative** menggunakan threshold **90 detik** (`now() - last_seen_at <= 90s`).
* Ketika Worker offline, job `ai_text` tetap menunggu (`queued`) — **tidak ada** Web Studio takeover dan **tidak ada** automatic background Worker start.

### 12.5 Manual 3-Tier Fallback, Idempotency, Draining & Stale Recovery (`IMPLEMENTED` — Migration 008 & Stage 2A–2D)

Seluruh mekanisme Manual 3-Tier Fallback dijalankan di backend Web Studio ([web/src/lib/ai/manual-fallback-runner.ts](../web/src/lib/ai/manual-fallback-runner.ts)) menggunakan **6 RPC atomik Migration 008** (nol direct table write), dengan kebijakan server-controlled di **`public.worker_fallback_policy`** (`policy_key = 'manual_3tier'`, `service_role` SELECT-only):

* **Parameter Policy Aktual (`worker_fallback_policy`):**
  * Timeout per provider: **`15s`** × **`3`** provider (`Gemini → Groq → OpenRouter`) = nominal HTTP budget **`45s`** *(nominal budget, bukan jaminan hard wall-clock JS/external inference termination)*.
  * Default lease TTL: **`120s`** (valid `30–300s`); grace period: **`30s`** (valid `10–120s`); batas percobaan: maksimal **2 attempt per job**.
* **Alur Atomik & Fencing (`manual-fallback-runner.ts` + Migration 008):**
  1. CEO memicu `POST /api/studio/ai-text/manual-fallback` dengan tepat 4 field (`job_id`, `idempotency_key`, `ceo_fallback_approved: true`, `reason` 1–500 karakter).
  2. `studio_claim_manual_fallback` memeriksa replay `(job_id, idempotency_key)` terlebih dahulu (replay `completed` dikembalikan tanpa memanggil provider), memverifikasi `worker_jobs.status = 'failed'`, menaikkan `fallback_count` langsung saat claim, menerbitkan `fencing_token` dari `worker_fallback_fencing_seq`, dan mengizinkan fallback berjalan meskipun `heavy_compute` lokal berstatus `quarantined`.
  3. Setelah validasi immutable snapshot & ketersediaan API key, `studio_mark_manual_fallback_running` mengaktifkan attempt dan runner memulai adaptive sequential lease renewal (`studio_renew_manual_fallback_lease`).
  4. Runner menjalankan provider secara serial (`Gemini → Groq → OpenRouter`). Jika terjadi error dengan terminasi provider yang tidak terkonfirmasi (`timeout`, `network_error`, `unreadable_response`, `leaseLost`, atau `signal.aborted`), loop **wajib berhenti** tanpa memanggil provider berikutnya dan `studio_fail_manual_fallback_attempt` memindahkan attempt ke status **`draining`** (`provider_termination_state = 'unconfirmed'`) hingga melewati `drain_until`.
  5. Jika output lolos [validators.ts](../web/src/lib/ai/contracts/validators.ts) dan [domain-payload.ts](../web/src/lib/ai/domain-payload.ts) serta lease masih valid, `studio_complete_manual_fallback_atomic` memfinalisasi attempt, memperbarui `episodes`/`ideas_ledger`/`agent_states` ke `waiting_approval`, dan menyelesaikan job dalam satu transaksi PostgreSQL.
* **Stale Fallback Recovery (`POST /api/studio/ai-text/manual-fallback/recover`):**
  * Memanggil `studio_recover_stale_manual_fallbacks()` untuk memulihkan attempt `claimed`/`running` yang melewati `lease_expires_at + grace_period` atau attempt `draining` yang melewati `drain_until`. Recovery **tidak pernah** menjalankan ulang attempt secara otomatis.

### 12.6 Web Studio Governance Visibility, CEO Controls & Idempotency Lifecycle (`IMPLEMENTED` — Stage 2C & Stage 2D)
* **Snapshot & SSE Projection (`Stage 2C Step 1`):** `fetchStudioSnapshot()` ([studio-repository.ts](../web/src/lib/supabase/studio-repository.ts)) → `/api/studio/state` & `/api/studio/stream` (fingerprint governance lengkap) → `useStudioStream()` → `mapSnapshotToGovernanceView()` ([studio-adapter.ts](../web/src/lib/studio-adapter.ts)).
* **Komponen UI & Isolasi Tab (`Stage 2D`):**
  * **Tab Bos (CEO-Only):** [GovernanceOverviewCard.tsx](../web/src/components/GovernanceOverviewCard.tsx) menampilkan Worker Presence, Heavy Compute Lease & Quarantine, form CEO Enqueue AI Text, daftar job gagal untuk Manual 3-Tier Fallback, section **Stale Fallback Recovery (CEO)**, dan ringkasan Fallback Policy, dilengkapi modal [ClearQuarantineModal.tsx](../web/src/components/ClearQuarantineModal.tsx) dan [ManualFallbackModal.tsx](../web/src/components/ManualFallbackModal.tsx).
  * **Tab 6 Agen (`Nolan`..`Evelyn`):** [InspectionPanel.tsx](../web/src/components/InspectionPanel.tsx) hanya menampilkan [AgentAiTextJobCard.tsx](../web/src/components/AgentAiTextJobCard.tsx) secara **read-only** tanpa tombol mutasi governance/fallback.
* **Parent Lifecycle & Concurrency Dua Arah ([CurioHouseStudio.tsx](../web/src/components/CurioHouseStudio.tsx) & [studio-governance-actions.ts](../web/src/lib/studio-governance-actions.ts)):**
  * `idempotency_key` dikelola di parent (`pendingFallbackKeysRef`, slot `${jobId}:${fallbackCount}`), tidak pernah dirender di DOM atau disimpan di `localStorage`/`sessionStorage`, dipertahankan saat timeout/error/attempt non-terminal (`claimed | running | draining`), dan hanya dibersihkan lewat `reconcileFallbackIdempotencyKeys()` berdasarkan snapshot server.
  * Proteksi concurrency dua arah sinkron (`isRunningManualFallbackRef` ↔ `isRecoveringStaleRef` + UI `disabled` state) melalui pure parent controllers `executeOpenManualFallback`, `executeConfirmManualFallback`, dan `executeRecoverStaleFallbacks` mencegah overlap antara Manual Fallback dan Stale Recovery.

### 12.7 Status Milestone Integrasi Antigravity CLI Bridge & Governance
| Milestone | Cakupan | Status |
| :--- | :--- | :--- |
| **Milestone `3.1`–`3.3`** | Spesifikasi awal Antigravity CLI Bridge & kontrak governance | `COMPLETED` *(diperbarui oleh implementasi M3.4–3.5D)* |
| **Milestone `3.4`** | Antigravity CLI Bridge (`agy` runner, `--settings`, `stream-json` parser, `ai_text` handler) | `IMPLEMENTED & TESTED (Local)` |
| **Milestone `3.5A`** | Migration 006 (`worker_resource_leases`, `worker_quarantine_audit_logs`, heavy-compute governance RPCs) | `IMPLEMENTED & PRODUCTION VERIFIED` |
| **Milestone `3.5B`** | Worker process containment, OS mutex, heavy-compute lease, & quarantine reporting (`poller.py`) | `IMPLEMENTED & TESTED (Local)` |
| **Milestone `3.5C`** | Worker Auth & Proxy Routes (`/api/worker/*`), Migration 007 (`worker_presence`, `worker_complete_ai_text_job_atomic`), `snapshot-builder.ts`, CEO Enqueue & Clear Quarantine | `IMPLEMENTED & TESTED (Local)` *(Migration 007: `PRODUCTION VERIFIED`)* |
| **Milestone `3.5D` Stage 1** | Migration 008 (`worker_fallback_policy`, `worker_fallback_attempts`, `worker_fallback_fencing_seq`, 6 RPCs Manual Fallback) | `IMPLEMENTED & PRODUCTION VERIFIED` *(DISPOSABLE PG VERIFIED — PostgreSQL 16: 31 live tests berhasil pada disposable database; PostgreSQL 17: validasi eksekusi SQL deployment Migration 008 berhasil pada disposable database)* |
| **Milestone `3.5D` Stage 2A** | Shared server helpers (`domain-payload.ts`), Migration 008 P0409 error mapping (`worker-auth.ts`) | `IMPLEMENTED & TESTED (Local)` |
| **Milestone `3.5D` Stage 2B** | `manual-fallback-runner.ts` + CEO endpoints `/api/studio/ai-text/manual-fallback` & `/recover` | `IMPLEMENTED & TESTED (Local)` |
| **Milestone `3.5D` Stage 2C** | Studio Snapshot & SSE governance projection + Worker periodic presence reporting (`30s`) | `IMPLEMENTED & TESTED (Local)` |
| **Milestone `3.5D` Stage 2D Step 1** | Read-Only Governance Visibility UI (`GovernanceOverviewCard`, `AgentAiTextJobCard`, `TopHud`) | `COMPLETED & TESTED (Local)` |
| **Milestone `3.5D` Stage 2D Step 2** | CEO Enqueue AI Text & Clear Quarantine UI (`ClearQuarantineModal`, `studio-governance-actions.ts`) | `COMPLETED & TESTED (Local)` |
| **Milestone `3.5D` Stage 2D Substep 3.1** | Manual Fallback client actions & `ManualFallbackModal.tsx` | `COMPLETED & TESTED (Local)` |
| **Milestone `3.5D` Stage 2D Substep 3.2** | Manual Fallback UI Integration & Idempotency Lifecycle (`pendingFallbackKeysRef`) | `COMPLETED & TESTED (Local)` |
| **Milestone `3.5D` Stage 2D Substep 3.3 Step 1** | CEO Stale Fallback Recovery — Parent Integration (`executeRecoverStaleFallbacks`) | `COMPLETED & TESTED (Local)` |
| **Milestone `3.5D` Stage 2D Substep 3.3 Step 2** | CEO Stale Recovery UI & Bidirectional Concurrency Guard (`executeOpenManualFallback`, `executeConfirmManualFallback`) | `COMPLETED & TESTED (Local)` |
| **Milestone `3.5D` Stage 2D Substep 3.3 Step 3** | Documentation Sync (`PRD.md` v1.4 & `BLUEPRINT.md` v1.12) | `COMPLETED` |
| **Milestone `3.5E`** | Controlled Production Live E2E Verification (`Step 1`–`Step 5`) & Runtime Fixes (`07c3d8a`, `14755f9`) | `CONDITIONAL PASS — CLOSED WITH LIMITATIONS` |
| **Future (`DEFERRED`)** | Pemilihan model per karyawan (`agent_ai_configs` / `agy models`), LunaVault Motion Graphics, Fase 3 `n8n`, Fase 4 VPS/`9Router`/`Whisper` | `DEFERRED — NOT IMPLEMENTED` |

### 12.8 Milestone 3.5E — Hasil Verifikasi Live Production & Limitasi (`CONDITIONAL PASS`)

* **Baseline Git & Production (Step 5 Final Audit, `2026-12-15`):**
  * Repository: branch `main`, `HEAD === origin/main === 14755f961e3f0ea6e096c001ba35614486b0cdc0`, working tree clean; mencakup dua perbaikan runtime Worker selama 3.5E (`07c3d8a` untuk wiring `WorkerApiClient` dan `14755f9` untuk isolasi OS temp directory `AiTextHandler`).
  * Target Production: Web Studio `https://curiohouse.ridwanfaiz.web.id` (Vercel), Supabase Production (Migrations `001`–`008`), dan Local Worker `curiohouse-local-worker` (dimulai manual di host Windows 11 dengan `agy.exe v1.5.27`, `WORKER_VOICE_DIRECTION_ENABLED=false`).
* **Implementasi & Verifikasi Live Production (`PASS`):**
  * **Worker Presence (Step 2B):** `curiohouse-local-worker` terverifikasi live di Production untuk pelaporan `online` (interval heartbeat 30 detik), transisi server-authoritative ke `offline` setelah threshold 90 detik pada disconnect mendadak, pemulihan kembali `online`, dan pelaporan `offline` saat clean `SIGINT` shutdown tanpa job tersisa.
  * **Nolan Happy Path (Step 3B):** Job `c47b54ba-9520-469e-b444-8442ca05efc5` pada `EP #9002` (`1d8388e2-d86d-4a77-9f7e-f9c4cae6e778`, channel `distriklol`) selesai via `antigravity_cli` dengan model `DEFAULT` (`attempts = 1`, `fallback_count = 0`); atomic completion berhasil dengan fencing token konsisten (`fencing_token = 2`, `finalized_fencing_token = 2`, `finalized_by_worker_id = curiohouse-local-worker`), 3 ide tersimpan di `ideas_ledger`, `EP #9002` berstatus `researching`, dan `nolan` berstatus `waiting_approval` menunggu CEO approval. Direktori `%TEMP%\curiohouse-agy-runs` bersih (`0` item) dan `0` stray `agy.exe`.
  * **Stale Recovery Empty-State Smoke Test (Step 4B):** Tepat satu pemanggilan `POST /api/studio/ai-text/manual-fallback/recover` dengan body `{}` melalui sesi CEO mengembalikan HTTP `200` dengan feedback empty-state dan nol efek samping pada database maupun episode.
  * **Kondisi Database & Governance Pasca-Verifikasi (Step 5):** `active_jobs = 0` (`queued`/`running`), `heavy_compute` berstatus `free` dengan `fencing_token = 2` (`holder_worker_id = null`, `holder_job_id = null`), `quarantine_epoch = 0` (`quarantine_id = null`, `worker_quarantine_audit_logs = 0`), `worker_fallback_attempts = 0`, `worker_fallback_policy` aktif (`manual_3tier`: `15s × 3`, `45s` nominal, `120s` TTL, `30s` grace), serta `curiohouse-local-worker` aktif `online` (`quarantined = false`).
* **Keterbatasan & Pengujian yang Belum Dilakukan (Dicatat Terpisah — Bukan Status Lulus):**
  * **Live Manual 3-Tier Fallback (`BLOCKED / NOT TESTED`):** Belum diuji live ke provider `Gemini → Groq → OpenRouter` di Production karena API key Production belum diverifikasi (jalur kode dan RPC terverifikasi pada unit test dan disposable PostgreSQL).
  * **Non-Empty Stale Recovery (`NOT TESTED` di Production):** Perilaku pemulihan non-empty telah diverifikasi melalui 13 automated tests pada disposable PostgreSQL environment, tetapi belum diuji langsung di Production.
  * **Sequence Counter `worker_fallback_fencing_seq` (`UNVERIFIED` via PostgREST):** Nilai counter sequence belum dapat diverifikasi melalui PostgREST (eksistensi objek dan privilege `PRODUCTION VERIFIED` saat deployment Migration 008).
  * **Pre-Existing Ekko Test Failure (Di Luar Scope 3.5E):** `worker/tests/test_ekko_handler.py::test_13_poller_timeout_kills_render_blocks_upload_and_waits_before_cleanup` gagal secara pre-existing sejak baseline sebelum Milestone 3.5E (`700cabf`).
  * **UX Backlog Enqueue Tifa:** Selector `idea_id` untuk enqueue Tifa belum tersedia di [GovernanceOverviewCard.tsx](../web/src/components/GovernanceOverviewCard.tsx) (non-blocking bagi penutupan Milestone 3.5E).
* **Kesimpulan Akhir Milestone 3.5E:** **`CONDITIONAL PASS — MILESTONE 3.5E CLOSED WITH LIMITATIONS`**.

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
| `v1.12` | 2026-12-13 (Milestone 3.5D Stage 2D Doc Sync) | Sinkronisasi menyeluruh `BLUEPRINT.md` dengan implementasi aktual Milestones `3.4`–`3.5D`: pembaruan Bagian 1–3 (jalur default `Web Studio → Worker Proxy API → Local Worker → Antigravity CLI`, Manual 3-Tier Fallback `router.ts` + `manual-fallback-runner.ts`, `/api/ai/*` sebagai `LEGACY — RETAINED, NOT DEFAULT`), Bagian 5 (Migrations 006–008 `PRODUCTION VERIFIED` lengkap dengan seluruh tabel, sequence, dan signature RPC aktual), Bagian 7–8 (`WORKER_API_TOKEN`, pemisahan autentikasi Worker vs CEO, RLS & grants), dan Bagian 12 (penggantian kontrak pra-implementasi dengan kontrak aktual resource governance, Worker presence 90s, Manual 3-Tier Fallback maks 2 attempt + draining, Stale Fallback Recovery, Governance UI, `agent_ai_configs` sebagai `DEFERRED — NOT IMPLEMENTED`, dan status milestone 3.4–3.5D). |
| `v1.13` | 2026-12-15 (Milestone 3.5E Closure Patch) | Penyelarasan Bagian 12 dengan hasil Milestone 3.5E (`CONDITIONAL PASS — MILESTONE 3.5E CLOSED WITH LIMITATIONS`): dokumentasi commit `07c3d8a` (`WorkerApiClient` wiring dengan fail-closed `try/finally: close()` pada Bagian 12.4.3) dan `14755f9` (isolasi `%TEMP%\curiohouse-agy-runs` via `temp_base_dir=None` di `AiTextHandler` pada Bagian 12.2), penambahan baris Milestone `3.5E` pada tabel 12.7, serta penambahan Subbagian `12.8` berisi baseline Git & Production, hasil Worker Presence, Nolan happy path, Stale Recovery empty-state smoke test, kondisi DB/governance, dan seluruh keterbatasan pengujian termasuk redaksi terpisah untuk non-empty stale recovery pada disposable PostgreSQL. |
