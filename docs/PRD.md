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
1. **Gerbang Login / PIN CEO:** Akses ke `curiohouse.ridwanfaiz.web.id` wajib dilindungi autentikasi/PIN khusus agar hanya CEO yang dapat memberi tugas, melihat draf, dan memakai kuota AI.
2. **Human-in-the-Loop (2 Titik Cek):**
   * *Titik Cek 1:* Persetujuan naskah + *storyboard* (setelah Tifa & Rohan selesai) sebelum masuk render.
   * *Titik Cek 2:* Persetujuan preview MP4 + caption 4 platform (setelah Ekko & Evelyn selesai) sebelum tayang.
3. **Anti-Duplikat:** Setiap ide yang sudah dipakai dicatat di memori agar Nolan tidak mengulang topik yang sama.

---

## 6. Roadmap Bertahap (4 Fase)
Pengerjaan dilakukan bertahap dalam langkah-langkah kecil dan terukur:
* **Fase 1 — Kantor Hidup & Tim Teks:** Setup Next.js PWA + Login PIN + Kantor Pixel-Art (HP & Desktop) + Supabase Realtime + 3-Tier AI Fallback (Nolan, Tifa, Rohan, Evelyn) + Deploy ke `curiohouse.ridwanfaiz.web.id` + `yt-dlp` lokal untuk riset Nolan.
* **Fase 2 — Pabrik Audio & Video:** Aset 2D Kiko/Bara/Pak Kumis & Sang Arsiparis + Worker lokal Marika (`Edge-TTS` + `FFmpeg`) & Ekko (`Remotion` + `Three.js` Hybrid 2.5D & Collage).
* **Fase 3 — Distribusi Multi-Platform:** Semi-auto (download dari PWA/Telegram) → Integrasi **n8n** untuk auto-publish terjadwal ke YT Shorts, TikTok, IG Reels, dan FB Reels.
* **Fase 4 — Analitik & Skala 24/7 (Opsional):** Tarik data *views* asli ke HUD `Tayang/Views`, tambah `Whisper` jika memakai suara sendiri/clone, dan pindah worker + `9Router` ke VPS 24/7.
