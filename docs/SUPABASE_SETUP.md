# CurioHouse — Panduan Setup Supabase (Migrations 001–005)

Dokumen ini menjelaskan konfigurasi database Supabase, eksekusi 5 file migrasi SQL, private Storage `curiohouse-media`, serta arsitektur keamanan **CEO PIN Gate + Row Level Security (RLS)** untuk **CurioHouse**.

---

## 1. Environment Variables Wajib

Isi variabel berikut di `web/.env.local` (lokal, diabaikan `.gitignore`) dan di **Vercel → Project Settings → Environment Variables** saat deploy:

| Variabel | Scope | Wajib | Keterangan |
| :--- | :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Browser & Server | Ya | Project URL dari Supabase Dashboard (`https://<ref>.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser & Server | Ya | Anon/Publishable key publik dari Supabase Dashboard (tunduk pada RLS) |
| `SUPABASE_SECRET_KEY` | **Server-Only** | Ya | Secret key server Supabase (`sb_secret_...`, prioritas utama; fallback kompatibilitas: `SUPABASE_SERVICE_ROLE_KEY`). **JANGAN** pernah dipakai di Client Component atau diberi prefix `NEXT_PUBLIC_` |

*Template kosong tersedia di `web/.env.example`.*

---

## 2. File Migrasi & Seed

Seluruh skema dikelola secara *version-controlled* di folder `supabase/`:

1. **`supabase/migrations/20261127000100_init_core_schema.sql`**
   Membuat 5 tabel inti sesuai `docs/BLUEPRINT.md`:
   - `public.channels` — Profil `Distriklol` & `LunaVault` (`character_manifest_json`, `tone_prompt`, `voice_id`).
   - `public.ideas_ledger` — Memori riset anti-duplikat per channel (unique index case-insensitive pada `(channel_id, lower(trim(title)))`).
   - `public.episodes` — Data produksi episode (hook JSON, naskah terpilih, storyboard JSON, caption JSON, URL audio/video, skor hook/hype, `error_count`).
   - `public.agent_states` — Status live `boss` + 6 karyawan (`nolan`, `tifa`, `rohan`, `marika`, `ekko`, `evelyn`).
   - `public.worker_jobs` — Antrean tugas lokal/VPS worker (`yt_dlp`, `audio`, `render`).
2. **`supabase/migrations/20261127000200_enable_rls_policies.sql`**
   Mengaktifkan **Row Level Security (RLS)** pada seluruh 5 tabel dengan kebijakan ketat *default-deny* untuk `anon` dan akses penuh khusus `service_role`.
3. **`supabase/migrations/20261128000100_studio_transactional_actions.sql`** *(Phase 1D.2.4.1)*
   Menambahkan kolom `revision_count`, memperluas CHECK constraint `episodes.status` (termasuk `script_approved` & `revision_requested`), menambahkan partial unique index `episodes_one_active_per_channel_uniq`, 1 fungsi helper lock internal (`public.studio_acquire_worker_reset_lock`), serta 4 fungsi RPC transaksional (`studio_start_mission`, `studio_approve_episode`, `studio_request_revision`, `studio_reset_agents_idle`) yang hanya dapat dieksekusi oleh `service_role`.
4. **`supabase/migrations/20261128000200_worker_queue_and_storage.sql`** *(Phase 2.1 — Migration 004)*
   Memperluas `public.worker_jobs` dengan kolom lease/heartbeat/retry (`locked_by`, `locked_at`, `heartbeat_at`, `attempts`, `max_attempts`, `last_error`), constraint `attempts >= 0` & `max_attempts between 1 and 10`, partial unique index `worker_jobs_active_episode_type_uniq`, dan index `worker_jobs_running_heartbeat_idx`. Menambahkan 7 fungsi RPC antrean worker (`SECURITY INVOKER`, fixed `search_path`, khusus `service_role`): `worker_enqueue_job`, `worker_claim_next_job`, `worker_heartbeat_job`, `worker_complete_job`, `worker_fail_job`, `worker_cancel_job`, dan `worker_recover_stale_jobs`. Juga membuat private Storage bucket **`curiohouse-media`** (`public = false`, batas ukuran file `100 MB` / `104857600` byte, allowlist MIME `audio/mpeg`, `audio/mp3`, `audio/wav`, `application/json`, `video/mp4`, serta policy `service_role_full_access_curiohouse_media`).
5. **`supabase/migrations/20261129000100_ekko_atomic_render_finalization.sql`** *(Milestone 2.3.6 — Migration 005)*
   Menambahkan 1 fungsi RPC atomik `public.worker_complete_render_job` (`SECURITY INVOKER`, fixed `search_path`, khusus `service_role`) untuk menyelesaikan job `render` Ekko secara atomik dalam satu transaksi (validasi URI Storage, verifikasi lease & status `rendering`, pembaruan `episodes.video_url` → `waiting_final_approval`, penyelesaian `worker_jobs`, dan pembaruan `agent_states` Ekko → `done`).
6. **`supabase/seed.sql`**
   Seed idempoten **hanya** untuk data fondasi: 2 channel resmi (`distriklol`, `lunavault`) dan 7 aktor studio (`boss` + 6 karyawan) dalam status bersih `idle` (tanpa episode/progres palsu).

### Ringkasan Objek Database Terverifikasi (`VERIFIED`)
- **5 Tabel Inti (RLS Enabled, default-deny `anon`/`authenticated`, akses penuh khusus `service_role`):** `channels`, `ideas_ledger`, `episodes`, `agent_states`, `worker_jobs`.
- **14 Fungsi SQL Total:**
  - **12 Application RPCs** (`service_role` only): 4 Studio RPCs (`studio_start_mission`, `studio_approve_episode`, `studio_request_revision`, `studio_reset_agents_idle`), 7 Worker Queue RPCs (`worker_enqueue_job`, `worker_claim_next_job`, `worker_heartbeat_job`, `worker_complete_job`, `worker_fail_job`, `worker_cancel_job`, `worker_recover_stale_jobs`), dan 1 Atomic Render RPC (`worker_complete_render_job`).
  - **2 Fungsi Internal / Trigger** (tidak dipanggil langsung sebagai RPC aplikasi): `public.set_updated_at()` (trigger timestamp, Migration 001) dan `public.studio_acquire_worker_reset_lock()` (helper advisory lock internal yang dipanggil oleh `studio_reset_agents_idle` & `worker_enqueue_job`, Migration 003).
- **1 Private Storage Bucket:** `curiohouse-media` (`public = false`, limit `100 MB`, MIME allowlist ketat, policy `service_role` only).

---

## 3. Cara Menjalankan Migrasi (Manual di Supabase Dashboard atau CLI)

### Opsi A — Supabase Dashboard SQL Editor (Paling Cepat)
1. Buka **Supabase Dashboard** → pilih proyek **CurioHouse** → menu **SQL Editor**.
2. Jalankan isi file berikut secara berurutan:
   - Langkah 1: `supabase/migrations/20261127000100_init_core_schema.sql`
   - Langkah 2: `supabase/migrations/20261127000200_enable_rls_policies.sql`
   - Langkah 3: `supabase/migrations/20261128000100_studio_transactional_actions.sql`
   - Langkah 4: `supabase/migrations/20261128000200_worker_queue_and_storage.sql`
   - Langkah 5: `supabase/migrations/20261129000100_ekko_atomic_render_finalization.sql`
   - Langkah 6: `supabase/seed.sql`
3. Verifikasi di menu **Table Editor** & **Storage** bahwa ke-5 tabel aktif dengan **RLS Enabled**, bucket private `curiohouse-media` terbuat, `channels` berisi 2 baris (`Distriklol`, `LunaVault`), dan `agent_states` berisi 7 baris (`idle`).

### Opsi B — Supabase CLI (Opsional)
```powershell
npx supabase login
npx supabase link --project-ref <PROJECT_REF>
npx supabase db push
```
*(Lalu jalankan `supabase/seed.sql` via SQL Editor atau `psql`.)*

---

## 4. Arsitektur Keamanan: CEO PIN Gate + Supabase RLS

CurioHouse menggunakan gerbang autentikasi **CEO PIN khusus** (`curiohouse_session` cookie `HttpOnly` + HMAC-SHA256 yang diverifikasi oleh `web/src/proxy.ts` dan `web/src/lib/auth.ts`), **bukan** Supabase Auth (`auth.users`).

Implikasi keamanannya (Defense-in-Depth — Privilege + RLS):
- Browser client (`web/src/lib/supabase/client.ts`) yang memakai `NEXT_PUBLIC_SUPABASE_ANON_KEY` terhubung ke PostgreSQL sebagai role **`anon`** (`auth.uid() IS NULL`).
- Migrasi 002 secara eksplisit menjalankan `REVOKE ALL` pada seluruh 5 tabel dan fungsi `set_updated_at()` dari `PUBLIC`, `anon`, dan `authenticated`, serta mengaktifkan **RLS default-deny** (nol policy publik). Dengan demikian, pemegang `NEXT_PUBLIC_SUPABASE_ANON_KEY` **tidak memiliki hak akses SQL maupun RLS** untuk membaca ataupun mengubah data.
- Migrasi 002 secara eksplisit memberikan `GRANT SELECT, INSERT, UPDATE, DELETE` hanya kepada `service_role` (plus policy `to service_role`).
- Seluruh operasi baca/tulis database dari aplikasi web wajib melewati **Next.js Route Handlers / Server Actions** yang sudah terlindungi CEO PIN Gate (`web/src/proxy.ts` + validasi sesi server), lalu mengakses database melalui `createSupabaseAdminClient()` (`web/src/lib/supabase/server.ts`) menggunakan `SUPABASE_SECRET_KEY` (atau fallback `SUPABASE_SERVICE_ROLE_KEY`).

### Arsitektur Live Updates Terimplementasi (`IMPLEMENTED`)
CurioHouse mempertahankan kebijakan RLS default-deny untuk `anon` dan mengalirkan pembaruan status studio ke browser melalui endpoint **CEO-authenticated Server-Sent Events (SSE)** di `GET /api/studio/stream` (`web/src/app/api/studio/stream/route.ts` + `createStudioSseStream()`), yang membaca snapshot secara aman di server menggunakan `createSupabaseAdminClient()`. Browser tidak pernah mengakses tabel PostgreSQL langsung memakai `NEXT_PUBLIC_SUPABASE_ANON_KEY`.

---

## 5. Checklist Setup Awal Environment Baru
1. Ambil **`SUPABASE_SECRET_KEY`** (`sb_secret_...`, atau fallback `SUPABASE_SERVICE_ROLE_KEY`) dari Supabase Dashboard → **Project Settings → API** dan simpan secara terpisah di `web/.env.local` (serta `worker/.env` untuk Local Worker; jangan pernah di-commit).
2. Jalankan seluruh 5 file migrasi SQL secara berurutan (`001` → `005`) diikuti `supabase/seed.sql` (lihat Bagian 3).
3. Verifikasi bahwa RLS aktif pada 5 tabel inti, 12 application RPC terdaftar dengan hak eksekusi khusus `service_role`, dan bucket private `curiohouse-media` tidak bersifat publik.
