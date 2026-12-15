# CurioHouse — Product Requirements Document (PRD)

> **Status:** Final Draft (Hasil Brainstorming)  
> **Nama Kantor:** `CurioHouse`  
> **Domain Target:** `https://curiohouse.ridwanfaiz.web.id`  
> **Repo GitHub:** `CurioHouse`  
> **Bahasa Konten Utama:** Bahasa Indonesia  

---

## 1. Visi Produk
**CurioHouse** adalah sistem *"Kantor AI" multi-agent* yang berfungsi sebagai studio produksi konten video pendek vertikal (`9:16`) untuk multi-topik dan multi-platform (**YouTube Shorts, TikTok, Instagram Reels, dan Facebook Reels**).

Keunikan utama `CurioHouse` adalah antarmuka kontrolnya yang berbentuk **Modern Isometric Creative Office bergaya *high-resolution pixel-art***. Pemilik (CEO) dapat memantau 6 karyawan AI bekerja secara *real-time* di ruang studio kreatif yang hangat, profesional, dan hidup, meninjau hasil naskah/video, serta memberikan persetujuan (*Human-in-the-Loop*) langsung dari **HP (melalui PWA)** maupun **Desktop (*Command Center*)**.

---

## 2. Daftar Akun Konten & Profil Karakter (*Channel DNA*)

### Akun 1: `Distriklol`
* **Tema:** Meme absurd lucu & *storytime* komedi cepat (format *"Di distrik ini..."*, konflik konyol, montase usaha absurd, *callback plot twist*).
* **Style Animasi:** **Hybrid 2.5D** — Dunia 3D *low-poly* (rumah, halaman, trotoar, toko, ruang tamu) dipadukan dengan karakter **2D kartun *cutout*** bergaris tegas, bayangan jatuh di tanah 3D, *hard cut* 1–3 detik, dan subtitle 1 kata tebal di tengah.
* **Karakter Konsisten:**
  1. **Kiko (Tokoh Utama — Si Polos & Langganan Apes):** Rambut jabrik gelap, **kupluk kuning mencolok**, hoodie biru cerah, celana joger gelap. Gaya bicara cepat, heboh, santai Indonesia (*gue/lo*). Paket 8 ekspresi (datar, kaget melotot, mata bintang, nangis 1 tetes, marah berapi-api, keringat dingin, senyum pede, pasrah).
  2. **Bara (Sahabat — Si Santai & Penjatuh *Punchline*):** Hoodie merah marun, topi bisbol terbalik, tangan di saku. Wajah datar, bicara pelan dan sarkas tipis.
  3. **Pak Kumis (Template NPC Warga Distrik):** 1 badan dasar bapak-bapak berkumis tebal dengan aksesoris kepala/baju yang bisa diganti otomatis (peci/jas = Pak RT, topi koki = Penjual, topi biru = Satpam, dasi = Bos/Kasir).

### Akun 2: `LunaVault`
* **Tema:** Storytelling konspirasi, misteri sejarah, dan anomali sains yang menarik & memicu diskusi.
* **Style Animasi:** **Documentary Collage / Dark Motion Graphics** — Latar papan arsip gelap bertekstur, kliping koran, peta sepia, garis benang merah investigasi, kotak sensor hitam (`REDACTED`), stempel `RAHASIA`, efek *film grain*, header `LUNAVAULT // BERKAS #XXX`, dan subtitle sinematik.
* **Karakter Konsisten:**
  1. **Sang Arsiparis (Narator Tunggal Anonim):** Gaya ilustrasi 2D *flat-noir*, mantel panjang gelap (*trench coat*), pin bulan sabit perak di kerah, **kacamata bulat dengan pantulan cahaya putih** (mata tersembunyi), sarung tangan hitam.
  2. **Paket 5 Pose:** Memegang map arsip (opening), membenarkan kacamata dengan 1 jari (*plot twist*), menunjuk papan/peta (bukti), jari telunjuk di bibir (closing), siluet gelap (transisi).
  3. **Gaya Bicara:** Suara berat/tenang, tempo dokumenter, *opening* `"Berkas nomor XXX dibuka..."`, *closing* pemancing komentar `"Menurutmu, ini cuma kebetulan… atau memang sengaja disembunyikan?"`.

---

## 3. Roster 6 Karyawan Pixel `CurioHouse` + Bos

| Meja | Nama | Peran di Sistem | Ciri Pixel & Balon Status |
| :--- | :--- | :--- | :--- |
| **Bos** | **Kamu (CEO)** | Pemberi misi & *Approval* | Duduk di meja utama bagian atas. Muncul tanda **`!`** kuning berkedip saat ada hasil pekerjaan menunggu persetujuan. |
| **1** | **Nolan** | Kepala Riset & Ide | Rambut putih, pakaian gelap aksen biru. Dekat papan investigasi & tumpukan dokumen. Balon: `"Menemukan ide menarik!"` / `+1 Ide` |
| **2** | **Tifa** | Penulis Naskah | Rambut hitam panjang, outfit putih-hitam. Depan komputer dengan naskah & catatan. Bersemangat (efek *On Fire*) saat membuat 3 versi hook (`A/B/C`). Balon: `"Hook B paling kuat!"` |
| **3** | **Rohan** | Sutradara Visual | Rambut hijau & pakaian khas Rohan, memakai baret, membawa *sketchbook*, dikelilingi *storyboard*. Balon: `"Cut ke close-up!"` |
| **4** | **Marika** | Audio & SFX | Rambut pirang, pakaian putih keemasan, headphone besar di depan *audio mixer* & mikrofon. Balon: `"Audio berhasil di-mix!"` |
| **5** | **Ekko** | Video Editor & Rendering | Rambut putih aksen merah, 2 monitor menampilkan *timeline* editing & preview video (efek *On Fire* saat render). Balon: `"Render 80%..."` |
| **6** | **Evelyn** | Manajer Sosmed | Desain mengikuti karakter Evelyn dari mod Baldur's Gate. Di meja depan dengan beberapa layar sosmed (YouTube, TikTok, IG, FB). Balon: `"Siap tayang, Boss!"` |

---

## 4. Desain Antarmuka — Modern Isometric Creative Office (PWA HP & Desktop)

### 4.1 Konsep Visual & Estetika
> **Modern Isometric Creative Office dengan estetika *high-resolution pixel-art*.** Ruang studio memadukan lantai kayu *light oak*, dinding *warm ivory*, furnitur kayu modern & warna netral kalem, jendela kaca panorama & partisi kaca transparan, pencahayaan alami yang hangat, serta bayangan ambien yang halus. Atmosfer studio terasa hangat, profesional, dan hidup—adaptif antara nuansa cerah untuk **`Distriklol`** dan pencahayaan *dark creative studio* untuk **`LunaVault`**.

### 4.2 Struktur Ruangan & Pembagian Zona
Kanvas isometrik studio dibagi menjadi 5 zona fungsional yang rapi dan saling terhubung oleh lorong jalan terbuka:
1. **Zona Eksekutif CEO / Bos (Atas-Tengah):** Meja kayu eksekutif minimalis, kursi ergonomis, monitor kontrol studio, karpet aksen, dan *glass whiteboard* strategi di belakangnya.
2. **Zona Riset & Penulisan (Kiri-Tengah):** Area tenang dengan pencahayaan alami dekat jendela kaca besar untuk **Nolan** & **Tifa**.
3. **Zona Produksi Visual, Audio & Render (Tengah-Kanan):** Cluster kreatif dengan partisi kaca akustik tipis untuk **Rohan**, **Marika**, dan **Ekko**.
4. **Zona Publikasi & Resepsionis Sosmed (Depan-Kiri):** Area *front-desk* modern dengan counter ramping & layar analitik multi-platform untuk **Evelyn**, berbatasan dengan lantai pintu masuk.
5. **Common Area & Coffee Corner (Sisi Kanan & Kiri-Atas):** Sofa santai minimalis, meja kopi rendah, rak buku/trofi, tanaman hias indoor, dan *coffee corner* (mesin kopi/dispenser) tempat karyawan beristirahat saat `idle`/`done`.

### 4.3 Workstation Khusus 6 Karyawan AI + Area CEO
* **Bos (CEO):** Meja eksekutif modern + monitor dashboard + indikator approval **`!`** kuning (`#E6B84C`) berkedip saat ada draf/video menunggu keputusan.
* **1. Nolan (Riset & Ide):** Meja minimalis + papan riset/pinboard kaca, tumpukan catatan terorganisir, dan layar tren.
* **2. Tifa (Penulis Naskah):** Meja tulis modern + monitor skrip vertikal, lampu meja hangat, cangkir kopi, dan efek energi kerja (*On Fire* bergaya halus/tajam) saat menyusun 3 versi hook (`A/B/C`).
* **3. Rohan (Sutradara Visual):** Meja gambar/pen-display + *moodboard* storyboard di partisi kaca samping.
* **4. Marika (Audio & SFX):** Sudut akustik dengan partisi kaca/panel peredam, *audio mixer* dengan indikator EQ bergerak, dan mikrofon kondensor.
* **5. Ekko (Video Editor & Rendering):** *Dual-monitor / ultrawide editing bay* menampilkan *timeline* 9:16 dan progress bar render hidup.
* **6. Evelyn (Manajer Sosmed):** Counter modern di zona depan dengan 4 layar mini berwarna (YouTube Shorts, TikTok, Instagram Reels, Facebook Reels).

### 4.4 Sistem Balon Status, Indikator Approval & Interaksi
* **Balon Status:** Balon dialog bersih dan ringkas muncul tepat di atas kepala karakter terpilih atau karakter yang membutuhkan perhatian (tanpa menumpuk/menutupi wajah karakter lain), lengkap dengan penanda status kerja (`idle`, `working`, `on_fire`, `waiting_approval`, `done`, `error`).
* **Indikator Approval:** Tanda **`!`** kuning (`#E6B84C`) di atas Bos + tombol aksi utama pada Bottom HUD berubah menjadi **`✓ Review!`** berwarna kuning approval.
* **Interaksi Karakter & Workstation:**
  * Tap/klik karakter (baik saat duduk di kursi ergonomis maupun saat sedang berjalan) atau klik workstation langsung membuka detail hasil kerjanya di Panel Inspeksi.
  * Karyawan berstatus `idle`/`done` dapat bangun dari kursi dan berjalan (*roaming*) ke *coffee corner* atau *common area* mengikuti lorong bebas hambatan.
  * Aksi CEO (`Approve`, `Revisi`, `+ Misi Baru`) memicu animasi estafet (*handoff*) antar-meja + popup metrik ringan (`+Ide`, `+Hook`, `+Scene`).

### 4.5 Design Tokens & Tipografi
| Token | Peran | Nilai Acuan |
| :--- | :--- | :--- |
| **Background** | Latar luar aplikasi / kanvas | Charcoal (`#1E1F24`) |
| **Floor** | Lantai utama studio isometrik | Light Oak (`#DFC49F` / `#D3B389`) |
| **Wall** | Dinding interior studio | Warm Ivory (`#F6F1E7` / `#EAE2D3`) |
| **Furniture** | Meja kayu modern & netral kalem | Modern Wood (`#C29B70`) & Muted Neutral (`#6E747E` / `#4A4F57`) |
| **Accent** | Aksen aktif, tab, sorotan UI | Muted Blue (`#4E7EA8`) |
| **Approval** | Status menunggu persetujuan CEO | Approval Yellow (`#E6B84C`) |
| **Success** | Status selesai / tayang / online | Success Green (`#4F9A6A`) |
| **Error** | Status revisi / galat / peringatan | Muted Red (`#C85A53`) |

* **Tipografi:** `Press Start 2P` digunakan secara **terbatas** untuk elemen pixel/display (judul studio, badge status ringkas, angka metrik HUD). `Plus Jakarta Sans` digunakan untuk seluruh teks bacaan (naskah, hook, storyboard, caption, label tombol utama), dan `JetBrains Mono` untuk metadata teknis.

### 4.6 Responsivitas (Mode HP PWA & Mode Desktop)
* **Mode HP (PWA — Vertikal `9:16`):**
  1. **Top HUD:** Switcher channel aktif (`[Distriklol]` / `[LunaVault]`), total video jadi, indikator status sistem/AI, dan tombol kunci sesi.
  2. **Kanvas Kantor Isometrik (Tengah):** Tampilan penuh, responsif tanpa scroll horizontal, nyaman untuk tap karakter & workstation (`min-target >= 44px`).
  3. **Bottom HUD:** Progress episode aktif (`EP #04 · 65%`), 4 metrik baris atas (**Hook, Ide, Scene, Durasi**), 3 metrik baris bawah (**Hype, Tayang, Revisi**), serta 2 tombol utama (**`+ Misi Baru`** / **`✓ Review!`** & **`Menu`**).
  4. **Panel Inspeksi (Mobile):** Muncul sebagai *slide-up sheet* saat karakter atau tombol review ditekan.
* **Mode Desktop / Laptop (*Command Center* 2 Kolom):**
  * **Kolom Kiri:** Top HUD + Kanvas *Modern Isometric Creative Office* + Bottom HUD selalu tampil *live*.
  * **Kolom Kanan:** Panel inspeksi lebar (*sticky*) untuk membaca 3 versi naskah Tifa, memeriksa *storyboard* Rohan, audio Marika, preview MP4 Ekko, caption 4 platform Evelyn, dan eksekusi **Approve / Revisi** tanpa bolak-balik pop-up.

---

## 5. Keamanan & Kontrol Produk
1. **Gerbang Login / PIN CEO & Pemisahan Autentikasi Worker:** Akses ke `curiohouse.ridwanfaiz.web.id` dan seluruh aksi Web Studio wajib dilindungi autentikasi/PIN CEO (cookie sesi `HttpOnly`, `Secure`, `SameSite=Lax`). Komunikasi Local Worker ke Web Studio Proxy (`/api/worker/*`) menggunakan bearer token terpisah (`WORKER_API_TOKEN`) yang tidak dapat dipakai untuk aksi khusus CEO.
2. **Human-in-the-Loop (2 Titik Cek & Approval Seluruh Output):**
   * *Titik Cek 1:* Persetujuan naskah + *storyboard* (setelah Tifa & Rohan selesai) sebelum masuk render.
   * *Titik Cek 2:* Persetujuan preview MP4 + caption 4 platform (setelah Ekko & Evelyn selesai) sebelum tayang.
   * Seluruh output agen teks — baik dari jalur default Local Worker maupun Manual 3-Tier Fallback — wajib melewati persetujuan CEO di Web Studio (`waiting_approval`).
3. **CEO-Only Governance Controls:**
   * Hanya CEO (tab **Bos**) yang dapat mengantrekan job `ai_text` ke Local Worker, memicu **Manual 3-Tier Fallback**, membersihkan **Heavy Compute Quarantine** secara manual, dan menjalankan **Stale Fallback Recovery**. Tab 6 karyawan AI hanya menampilkan status job secara *read-only*.
   * **Manual 3-Tier Fallback** dibatasi maksimal **2 attempt per job**, mewajibkan persetujuan eksplisit CEO untuk setiap attempt, dan **tidak pernah** berjalan sebagai *automatic fallback* maupun *automatic retry*.
   * Pemulihan **Heavy Compute Quarantine** dan **Stale Fallback Recovery** bersifat manual oleh CEO; Stale Recovery hanya memulihkan attempt yang kedaluwarsa/selesai masa *drain* dan tidak pernah menjalankan ulang attempt secara otomatis.
4. **Anti-Duplikat:** Setiap ide yang sudah dipakai dicatat di memori (`ideas_ledger`) agar Nolan tidak mengulang topik yang sama.

---

## 6. Roadmap Bertahap (4 Fase)
Pengerjaan dilakukan bertahap dalam langkah-langkah kecil dan terukur:
* **Fase 1 — Kantor Hidup & Tim Teks:** Setup Next.js PWA + Login PIN + Kantor Pixel-Art (HP & Desktop) + Supabase Realtime/SSE + agen teks (Nolan, Tifa, Rohan, Evelyn) + Deploy ke `curiohouse.ridwanfaiz.web.id` + `yt-dlp` lokal untuk riset Nolan. *(Berevolusi pada Milestone 3.4–3.5D: jalur default pemrosesan AI Text berjalan serial via **Antigravity CLI Bridge** di Local Worker yang dijalankan manual dengan model `DEFAULT`, sedangkan **3-Tier API** `Gemini → Groq → OpenRouter` berfungsi sebagai **Manual Fallback** dengan persetujuan eksplisit CEO).*
* **Fase 2 — Pabrik Audio & Video:** Aset 2D Kiko/Bara/Pak Kumis & Sang Arsiparis + Worker lokal Marika (`Edge-TTS` + `FFmpeg`) & Ekko (`Remotion` + `Three.js` Hybrid 2.5D & Collage) + Distriklol Cinematic Camera System + Governance & Manual Fallback Studio UI.
* **Fase 3 — Publikasi Otomatis (`DEFERRED`):** Integrasi `n8n` untuk penjadwalan & auto-upload 4 platform oleh Evelyn.
* **Fase 4 — Skala 24/7 (`DEFERRED`):** Migrasi worker ke VPS Linux, `9Router`, & `Whisper` bila dibutuhkan suara kustom, serta pemilihan model per karyawan (`agent_ai_configs` / `agy models`).

---

## 7. Distriklol Cinematic Camera System (`IMPLEMENTED` — Phase 3.9) & Batas Cakupan LunaVault

> **Status:** `IMPLEMENTED` (Phase 3.9 Step 1–4C — evaluator deterministik, shared easing, kopling `rig3D` + `puppet25D`, layout vertikal aman **Option C+**, serta alur opsional `cameraPlan` khusus Distriklol dari Rohan → Web Validator → Worker → Video Pipeline). Spesifikasi arsitektur teknis, kontrak data, dan pembagian tanggung jawab lapisan berada di [docs/BLUEPRINT.md](./BLUEPRINT.md) (Bagian 10).

### 7.1 Scope & Non-Goals
* **In-Scope (`Distriklol` — Cinematic 3D Comedy Camera System, `IMPLEMENTED`):**
  * Pergerakan kamera 3D Three.js yang terkopel secara visual (*2.5D parallax coupling*) dengan karakter 2D cutout (**Kiko**, **Bara**, **Pak Kumis**) melalui evaluator deterministik dan utilitas *shared easing*.
  * Framing shot, *sub-beats* (maks 2 per scene), dan perubahan komposisi yang melayani ritme komedi, reaksi, dan *punchline*.
  * Dukungan **camera hold** (kamera diam stabil) selama dialog cepat agar ekspresi dan subtitle mudah dibaca.
  * **Layout Option C+ (Platform Safe Universal Layout):** Penataan vertikal aman `1080×1920` (karakter, subtitle, dan Top HUD bebas dari overlay UI TikTok, Instagram Reels, dan YouTube Shorts) dengan kalibrasi lantai 3D agar karakter menapak solid.
  * **Kontrak Opsional `cameraPlan` (Khusus Distriklol):** Rohan dapat menghasilkan `cameraPlan` opsional melalui prompt khusus Distriklol, disanitasi secara permisif (*soft sanitization*) di Web validator, disanitasi defensif & diteruskan oleh Worker ke `render_props.json` (`schemaVersion: 1`), lalu dievaluasi oleh Video Pipeline. Storyboard lama tanpa `cameraPlan` tetap 100% kompatibel.
* **Non-Goals / Out-of-Scope saat ini:**
  * **LunaVault (`DEFERRED FEATURES`):** LunaVault **tidak** menggunakan sistem kamera 3D Distriklol, tidak menerima prompt/field `cameraPlan`, dan **bukan** turunan preset kamera Distriklol. LunaVault tetap menggunakan pipeline motion graphics terpisah dan akan dikembangkan secara tersendiri sebagai **Cinematic Motion Graphics System** (transformasi layer, parallax multi-bidang, pergerakan dokumen bukti, fokus/highlight objek bukti, animasi tipografi & HUD, transisi komposisi, serta gerak halus *Sang Arsiparis*).
  * Lip-sync berbasis viseme/fonem dan *multi-character two-shot* berada di luar cakupan paket kamera ini (`DEFERRED FEATURES` ke tahap berikutnya).

### 7.2 Perilaku Kamera yang Diharapkan (`Distriklol`)
1. **Gerak Kamera Bertujuan (Purposeful Comedy Motion):** Setiap pergerakan kamera wajib mendukung cerita—*wide/medium* untuk eksposisi lingkungan, *camera hold* saat penyampaian dialog, *snap zoom-in* atau *close-up* untuk *punchline*, dan *reaction shake* singkat saat kaget/marah. Hindari gerak kamera terus-menerus tanpa tujuan.
2. **Kopling Karakter ↔ Lingkungan 2.5D:** Saat kamera Three.js melakukan *dolly* atau *pan*, karakter 2D dan bayangan kontaknya di lantai harus ikut terskala dan bergeser secara proporsional sehingga karakter terasa menyatu di ruang 3D, bukan menempel statis di layar.
3. **Framing Aman & Anti-Clipping:** Karakter tidak boleh terpotong keluar batas frame `1080×1920`, tidak menutupi Top HUD (`DISTRIKLOL // EP #XXX`), dan tidak bertabrakan dengan zona aman subtitle.
4. **Deterministik per Frame:** Setiap posisi dan skala kamera harus 100% deterministik terhadap `(frame, fps)` Remotion agar hasil render identik pada setiap eksekusi.

### 7.3 Kebutuhan Shot & Preset (`Distriklol`)
* **Preset Inti (Wajib untuk tahap implementasi Distriklol):**
  * `static` — kamera diam (*deadpan* / dialog cepat).
  * `wide_shot` — eksposisi lokasi 3D.
  * `medium_shot` — framing narasi utama.
  * `close_up` — reaksi emosi / pengantar *punchline*.
  * `slow_zoom_in` — membangun ketegangan atau eskalasi absurditas.
  * `snap_zoom_in` — dorongan cepat ke wajah/karakter pada momen *punchline* lalu *hold*.
  * `reaction_shake` — getaran singkat teredam saat marah/kaget.
  * `pan_left` & `pan_right` — sapuan horizontal lingkungan atau arah pandang.
  * `off_center_left` & `off_center_right` — framing *rule-of-thirds* untuk variasi komposisi dan persiapan interaksi.
* **Preset Opsional (Tetap Didukung):** `slow_zoom_out` (tarikan keluar untuk *absurd reveal*).

### 7.4 Acceptance Criteria (Dapat Diuji)
1. **Kopling 2.5D Terukur:** Pada preset `close_up` dan `snap_zoom_in`, skala & posisi `CharacterPuppetLayer` berubah sinkron dengan posisi Z/X kamera Three.js; bayangan lantai tetap menempel di bawah sepatu karakter.
2. **Camera Hold Terbukti:** Pada shot yang menetapkan fase *hold*, transformasi kamera tetap konstan sepanjang rentang *hold* tersebut.
3. **Zero Clipping & Overflow:** Pada seluruh preset dengan batas clamping aktif, bounding box karakter tetap di dalam viewport `1080×1920` pada frame awal, tengah, dan akhir scene.
4. **Backward Compatibility 100%:** Episode lama (termasuk Episode `#9001` dari Phase 3.5) yang hanya memiliki string `camera` sederhana tanpa field kamera terstruktur tetap ter-render valid tanpa error dengan `render_props.json` `schemaVersion: 1`.
5. **Isolasi LunaVault:** Tidak ada perubahan perilaku visual maupun regresi pada `LunaVaultComposition`.

---

## 8. Implementation Status & Revision History

### 8.1 Status Fitur Saat Ini
| Status | Cakupan |
| :--- | :--- |
| **`IMPLEMENTED & PRODUCTION VERIFIED`** | **Supabase Schema & Migrations 001–008** (10 tabel inti & governance, 1 sequence `worker_fallback_fencing_seq`, private bucket `curiohouse-media`, seluruh RPC transaksional & governance termasuk `worker_resource_leases`, `worker_quarantine_audit_logs`, `worker_presence`, `worker_fallback_policy`, dan `worker_fallback_attempts` telah diterapkan dan diverifikasi di Supabase Production). |
| **`LIVE PRODUCTION VERIFIED — CONDITIONAL PASS (Milestone 3.5E)`** | Verifikasi live terkontrol di Production lulus (**`PASS`**) untuk: **Worker Presence** (interval heartbeat 30 detik, server-authoritative offline threshold 90 detik, pemulihan online, dan clean `SIGINT` shutdown), **Nolan Happy Path** menggunakan `antigravity_cli` (model `DEFAULT`, atomic completion, fencing token `2`, dan status `waiting_approval`), serta **Stale Recovery Empty-State Smoke Test** (HTTP `200`, tanpa efek samping). **Batasan pengujian aktif (bukan status lulus):** live **Manual 3-Tier Fallback** berstatus **`BLOCKED / NOT TESTED`** karena API key Production belum diverifikasi; **non-empty stale recovery** belum diuji langsung di Production; sequence counter `worker_fallback_fencing_seq` belum dapat diverifikasi melalui PostgREST; kegagalan test Ekko yang sudah ada sejak baseline berada di luar ruang lingkup Milestone 3.5E; dan UX backlog selector `idea_id` untuk enqueue Tifa belum tersedia di `GovernanceOverviewCard.tsx`. Lihat bukti teknis lengkap di [docs/BLUEPRINT.md](./BLUEPRINT.md) (Bagian 12.8). |
| **`IMPLEMENTED`** | Web Studio PWA & Desktop Command Center, CEO PIN Gate, CEO-authenticated SSE (`/api/studio/stream`), **Antigravity CLI Bridge (`agy`)** untuk 4 agen teks (`Nolan`, `Tifa`, `Rohan`, `Evelyn`, eksekusi serial, model terkunci `DEFAULT`, `prompts.ts` sebagai SSOT), **Worker API Proxy (`/api/worker/*`) + `WORKER_API_TOKEN`**, AI Text job lifecycle (`enqueue`, `claim`, `heartbeat`, `complete` atomik, `fail`, `finalization-status`), **Worker Presence** (pelaporan berkala 30s, server-authoritative offline threshold **90 detik**; job menunggu saat Worker offline), **Heavy Compute Lease & Quarantine** (fencing token, OS mutex, manual CEO Clear Quarantine), **Manual 3-Tier Fallback** (`Gemini → Groq → OpenRouter`, persetujuan eksplisit CEO per attempt, idempotency key, maks **2 attempt/job**, lease renewal adaptif, mekanisme `draining`, nol auto-fallback/auto-retry), **Stale Fallback Recovery** (manual CEO + proteksi concurrency dua arah), **CEO Governance UI** (tab Bos: `GovernanceOverviewCard`, `ClearQuarantineModal`, `ManualFallbackModal`, Stale Recovery) & **Agent Read-Only Job Visibility** (`AgentAiTextJobCard`), Marika Audio Engine (`Edge-TTS` + `FFmpeg`), Ekko Render Engine (`Remotion` + `Three.js` + strict `FFprobe`), **Distriklol Cinematic 3D Comedy Camera System (Phase 3.9 Step 1–4C)**, serta **Phase 3.10 Marika Voice Direction Engine (Step 1–2E.1, feature-flagged off default: `WORKER_VOICE_DIRECTION_ENABLED=false`)**. Detail teknis lengkap di [docs/BLUEPRINT.md](./BLUEPRINT.md). |
| **`TESTED / VERIFIED (Local & Disposable PG)`** | Seluruh **17 Web test suites** (`web/tests/*.test.mjs`, termasuk Stage 2A–2D Governance & Manual Fallback UI), `npm run lint`, `npx tsc --noEmit`, dan `npm run build` lulus penuh; Migrations 006–008 diverifikasi melalui **31 live PostgreSQL disposable tests** (PostgreSQL 16 & PostgreSQL 17 untuk file deployment Migration 008); Distriklol `cameraPlan` & isolasi LunaVault terverifikasi offline; Phase 3.10 Step 1–2E.1 terverifikasi offline (`132 PASS / 0 FAIL / 4 SKIPPED` @ `1214683`) & uji live lokal Step 2D.2/2E.2 (catatan evaluasi subjektif prosody Edge-TTS pada Checkpoint Step 2F.0). |
| **`LEGACY — RETAINED, NOT DEFAULT`** | Endpoint direct 3-Tier CEO `/api/ai/{nolan,tifa,rohan,evelyn}` beserta test suite-nya tetap dipertahankan untuk kompatibilitas, namun **bukan jalur default** (jalur default AI Text adalah Antigravity CLI melalui Local Worker, dan 3-Tier API digunakan sebagai Manual Fallback). |
| **`PLANNED`** | **Phase 3.10 Step 2F.1 — Blind A/B Evaluation (`NOT STARTED`):** perbandingan terkontrol Edge-TTS vs kandidat **ElevenLabs** dan **Gemini TTS** untuk `Distriklol` & `LunaVault` (keputusan final provider TTS belum ditentukan). Validasi Live E2E opsional pasca-Phase 3.9 & pratinjau metadata `cameraPlan` di InspectionPanel. |
| **`DEFERRED — NOT IMPLEMENTED`** | **Pemilihan model per karyawan (`agent_ai_configs` / sinkronisasi katalog `agy models`)** — implementasi saat ini mengunci seluruh agen teks ke model `DEFAULT`; LunaVault Cinematic Motion Graphics System; Viseme/Phoneme Lip-Sync & Modular SVG Rig; Two-Shot & 2D Punchline VFX; Fase 3 `n8n` Auto-Upload; Fase 4 VPS/`9Router`/`Whisper`. |

### 8.2 Revision History
| Versi | Tanggal | Ringkasan Perubahan |
| :--- | :--- | :--- |
| `v1.0` | Phase 1A | Draft final PRD awal (Visi, Channel DNA, 6 Karyawan, Office Design, Roadmap). |
| `v1.1` | 2026-12-01 (Phase 3.8) | Penambahan Bagian 7 (Distriklol Cinematic Camera System `PLANNED DESIGN`, batas LunaVault `DEFERRED FEATURES`, acceptance criteria) dan Bagian 8 (Implementation Status & Revision History). |
| `v1.2` | 2026-12-01 (Phase 3.9 Step 4D) | Pembaruan status Bagian 7 & 8.1 menjadi `IMPLEMENTED` / `VERIFIED` sesuai implementasi Phase 3.9 Step 1–4C (evaluator deterministik, shared easing, kopling `rig3D` + `puppet25D`, layout Option C+, serta integrasi opsional `cameraPlan` khusus Distriklol dengan isolasi LunaVault). |
| `v1.3` | 2026-12-03 (Phase 3.10 Doc Sync) | Sinkronisasi dokumentasi dengan commit `1214683` (tanpa perubahan kode aplikasi): pencatatan status `IMPLEMENTED`/`VERIFIED` Phase 3.10 Step 1–2E.1 (`WORKER_VOICE_DIRECTION_ENABLED=false` default, 132 PASS/0 FAIL/4 SKIPPED), Checkpoint Step 2F.0, rencana Step 2F.1 (`PLANNED`), serta arah `PLANNED DESIGN — NOT IMPLEMENTED` integrasi Google Antigravity. |
| `v1.4` | 2026-12-13 (Milestone 3.5D Stage 2D Doc Sync) | Sinkronisasi PRD dengan implementasi aktual Milestone 3.4–3.5D: pembaruan Bagian 5 (pemisahan autentikasi CEO vs Worker & CEO-only governance controls), Bagian 6 (evolusi jalur default AI Text via Antigravity CLI + Manual 3-Tier Fallback), Bagian 8.1 (Migrations 001–008 `PRODUCTION VERIFIED`, Antigravity CLI Bridge model `DEFAULT`, Worker Presence 90s, Heavy Compute Quarantine, Manual 3-Tier Fallback maks 2 attempt, Stale Recovery, CEO Governance UI, `/api/ai/*` sebagai `LEGACY — RETAINED, NOT DEFAULT`, dan pemilihan model per karyawan sebagai `DEFERRED — NOT IMPLEMENTED`), serta pembersihan 2 bullet duplikat Fase 3/4. |
| `v1.5` | 2026-12-15 (Milestone 3.5E Closure Patch) | Pencatatan hasil verifikasi live Production Milestone 3.5E (`CONDITIONAL PASS — MILESTONE 3.5E CLOSED WITH LIMITATIONS`) pada Bagian 8.1: pemisahan tegas antara item yang lulus verifikasi live (Worker Presence 30s/90s + clean shutdown, Nolan happy path `antigravity_cli` model `DEFAULT` + atomic completion + fencing token `2` + `waiting_approval`, Stale Recovery empty-state HTTP `200`) dan seluruh batasan pengujian aktif (`BLOCKED / NOT TESTED` live Manual 3-Tier Fallback, non-empty stale recovery belum diuji langsung di Production, sequence counter `worker_fallback_fencing_seq` belum terbaca via PostgREST, pre-existing Ekko test failure di luar scope 3.5E, serta UX backlog selector `idea_id` untuk enqueue Tifa di `GovernanceOverviewCard.tsx`), dengan rujukan bukti teknis ke `BLUEPRINT.md` Bagian 12.8. |
