# CurioHouse — Product Requirements Document (PRD)

> **Status:** Final Draft (Hasil Brainstorming)  
> **Nama Kantor:** `CurioHouse`  
> **Domain Target:** `https://curiohouse.ridwanfaiz.web.id`  
> **Repo GitHub:** `CurioHouse`  
> **Bahasa Konten Utama:** Bahasa Indonesia  

---

## 1. Visi Produk
**CurioHouse** adalah sistem *"Kantor AI" multi-agent* yang berfungsi sebagai studio produksi konten video pendek vertikal (`9:16`) untuk multi-topik dan multi-platform (**YouTube Shorts, TikTok, Instagram Reels, dan Facebook Reels**).

Keunikan utama `CurioHouse` adalah antarmuka kontrolnya yang berbentuk **kantor isometrik *pixel-art* ala *Game Dev Story* (Kairosoft)**. Pemilik (CEO) dapat memantau 6 karyawan AI bekerja secara *real-time*, meninjau hasil naskah/video, dan memberikan persetujuan (*Human-in-the-Loop*) langsung dari **HP (melalui PWA)** maupun **Desktop (*Command Center*)**.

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

## 4. Desain Antarmuka (PWA HP & Desktop)

### Aturan Kunci Estetika
> **Wajib menjaga estetika *pixel-art* retro ala Kairosoft (*Game Dev Story*) + HUD retro.** Pengaturan kerapian *spacing*, tipografi, dan responsivitas (mengikuti standar skill `impeccable`) **tidak boleh** mengubah tampilan kantor maupun HUD retro menjadi kartu SaaS modern biasa.

### A. Mode HP (PWA — Vertikal `9:16`)
1. **Top HUD:** Switcher proyek aktif (`[Distriklol]` / `[LunaVault]`), jumlah total video jadi, dan indikator kuota/status sistem.
2. **Kanvas Kantor Isometrik (Tengah):** Ruangan pixel-art `CurioHouse` berisi Meja Bos + 6 karyawan yang bergerak/berubah status secara *real-time* (tap karakter untuk melihat hasil kerjanya).
3. **Bottom HUD:**
   * Progress episode aktif (mis. `EP #04 · 60%`).
   * 4 metrik baris atas: **Hook** (skor terbaik), **Ide** (stok gudang), **Scene** (jumlah adegan), **Durasi** (detik).
   * 3 metrik baris bawah: **Hype** (skor potensi retensi), **Tayang** (jumlah video ter-publish), **Revisi/Error** (ikon merah).
   * 2 tombol utama: **`+ Misi Baru`** (berubah jadi **`✓ Review!`** saat ada tugas menunggu) & **`Menu`**.

### B. Mode Desktop / Laptop (*Command Center* 2 Kolom)
* **Kolom Kiri:** Kanvas kantor pixel-art `CurioHouse` + HUD Kairosoft yang selalu tampil *live*.
* **Kolom Kanan:** Panel inspeksi lebar untuk membaca 3 versi naskah Tifa, memeriksa *storyboard* Rohan, memutar audio Marika & preview MP4 Ekko, mengedit caption Evelyn, dan klik **Approve / Revisi** tanpa bolak-balik pop-up.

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
