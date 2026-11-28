# CurioHouse — Panduan Setup Supabase (Phase 1D.1)

Dokumen ini menjelaskan konfigurasi database Supabase, eksekusi migrasi SQL, dan arsitektur keamanan **CEO PIN Gate + Row Level Security (RLS)** untuk **CurioHouse**.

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
   Menambahkan kolom `revision_count`, memperluas CHECK constraint `episodes.status` (termasuk `script_approved` & `revision_requested`), menambahkan partial unique index `episodes_one_active_per_channel_uniq`, serta 4 fungsi RPC transaksional (`studio_start_mission`, `studio_approve_episode`, `studio_request_revision`, `studio_reset_agents_idle`) yang hanya dapat dieksekusi oleh `service_role`.
4. **`supabase/seed.sql`**
   Seed idempoten **hanya** untuk data fondasi: 2 channel resmi (`distriklol`, `lunavault`) dan 7 aktor studio (`boss` + 6 karyawan) dalam status bersih `idle` (tanpa episode/progres palsu).

---

## 3. Cara Menjalankan Migrasi (Manual di Supabase Dashboard atau CLI)

### Opsi A — Supabase Dashboard SQL Editor (Paling Cepat)
1. Buka **Supabase Dashboard** → pilih proyek **CurioHouse** → menu **SQL Editor**.
2. Jalankan isi file berikut secara berurutan:
   - Langkah 1: `supabase/migrations/20261127000100_init_core_schema.sql`
   - Langkah 2: `supabase/migrations/20261127000200_enable_rls_policies.sql`
   - Langkah 3: `supabase/migrations/20261128000100_studio_transactional_actions.sql`
   - Langkah 4: `supabase/seed.sql`
3. Verifikasi di menu **Table Editor** bahwa ke-5 tabel aktif, ikon **RLS Enabled** menyala di semua tabel, `channels` berisi 2 baris (`Distriklol`, `LunaVault`), dan `agent_states` berisi 7 baris (`idle`).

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

### Keputusan Arsitektur untuk Phase 1D.2 (Live Realtime)
Karena `anon` diblokir oleh RLS (demi keamanan), browser client tidak akan menerima event `postgres_changes` dari Supabase Realtime secara langsung sebelum kita memilih salah satu dari dua opsi aman berikut di **Phase 1D.2**:
1. **Opsi A (Direkomendasikan — Tanpa Melemahkan RLS):** Server Next.js mengalirkan update live ke browser melalui **CEO-authenticated Server-Sent Events (SSE) / API polling** dengan `createSupabaseAdminClient()`, atau menerbitkan JWT Supabase berdurasi pendek (`role: "authenticated"`) khusus sesi CEO yang valid lalu membuka policy `SELECT` hanya untuk `authenticated`.
2. **Opsi B:** Memigrasikan login CEO ke **Supabase Auth** agar `auth.uid()` bekerja langsung dengan Supabase Realtime & RLS native.

---

## 5. Langkah Manual yang Masih Perlu Dilakukan CEO
1. Ambil **`service_role` key** dari Supabase Dashboard → **Project Settings → API** dan tambahkan sebagai `SUPABASE_SERVICE_ROLE_KEY=...` di `web/.env.local` (jangan di-commit!).
2. Jalankan 2 file migrasi SQL + `supabase/seed.sql` di Supabase Dashboard SQL Editor (lihat Bagian 3).
3. Putuskan pilihan Realtime untuk Phase 1D.2 (**Opsi A** atau **Opsi B** di Bagian 4).
