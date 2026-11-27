export type ChannelSlug = "distriklol" | "lunavault";

export type AgentId =
  | "boss"
  | "nolan"
  | "tifa"
  | "rohan"
  | "marika"
  | "ekko"
  | "evelyn";

export type AgentState =
  | "idle"
  | "working"
  | "on_fire"
  | "waiting_approval"
  | "done"
  | "error";

export interface HookOption {
  label: "A" | "B" | "C";
  text: string;
  score: number;
  isWinner?: boolean;
}

export interface StoryboardScene {
  timeRange: string;
  location: string;
  character: string;
  expressionOrPose: string;
  camera: string;
  highlightText: string;
}

export interface PlatformCaption {
  platform: "YouTube Shorts" | "TikTok" | "Instagram Reels" | "Facebook Reels";
  title?: string;
  caption: string;
  hashtags: string;
}

export interface EmployeeSnapshot {
  id: AgentId;
  deskNumber: string;
  name: string;
  role: string;
  accentColor: string;
  state: AgentState;
  bubbleText: string;
  summary: string;
}

export interface ChannelSimulationData {
  slug: ChannelSlug;
  name: string;
  tagline: string;
  styleLabel: string;
  accentColor: string;
  totalFinishedVideos: number;
  episodeCode: string;
  episodeTitle: string;
  progressPercent: number;
  waitingApproval: boolean;
  approvalCheckpoint: string;
  metrics: {
    hookScore: number;
    ideaStock: number;
    sceneCount: number;
    durationSec: number;
    hypeScore: number;
    publishedCount: number;
    revisionCount: number;
  };
  employees: Record<AgentId, EmployeeSnapshot>;
  deliverables: {
    nolanIdeas: { title: string; angle: string; score: number; status: "Dipilih" | "Cadangan" }[];
    tifaHooks: HookOption[];
    tifaScript: string[];
    rohanScenes: StoryboardScene[];
    marikaAudio: {
      voiceId: string;
      tempo: string;
      bgm: string;
      sfxList: string[];
      wordTimestampsCount: number;
    };
    ekkoRender: {
      resolution: string;
      engine: string;
      progress: number;
      estimatedSizeMb: number;
      statusNote: string;
    };
    evelynCaptions: PlatformCaption[];
  };
}

export const INITIAL_CHANNELS: Record<ChannelSlug, ChannelSimulationData> = {
  distriklol: {
    slug: "distriklol",
    name: "Distriklol",
    tagline: "Komedi Absurd · Hybrid 2.5D",
    styleLabel: "3D Low-Poly + 2D Cutout (Kiko, Bara, Pak Kumis)",
    accentColor: "#3da5d9",
    totalFinishedVideos: 14,
    episodeCode: "EP #04",
    episodeTitle: "Di Distrik Ini, Parkir Motor Harus Pakai Password WiFi",
    progressPercent: 65,
    waitingApproval: true,
    approvalCheckpoint: "Titik Cek 1 · Naskah Tifa & Storyboard Rohan",
    metrics: {
      hookScore: 94,
      ideaStock: 12,
      sceneCount: 16,
      durationSec: 52,
      hypeScore: 91,
      publishedCount: 11,
      revisionCount: 0,
    },
    employees: {
      boss: {
        id: "boss",
        deskNumber: "BOS",
        name: "Bos (CEO)",
        role: "Pemberi Misi & Approver",
        accentColor: "#f7c948",
        state: "waiting_approval",
        bubbleText: "Cek Naskah EP #04!",
        summary: "Menunggu persetujuan Titik Cek 1 sebelum Marika & Ekko render.",
      },
      nolan: {
        id: "nolan",
        deskNumber: "01",
        name: "Nolan",
        role: "Kepala Riset & Ide",
        accentColor: "#3da5d9",
        state: "done",
        bubbleText: "+3 Ide Anti-Duplikat!",
        summary: "Selesai riset tren komedi parkir & validasi anti-duplikat di ideas_ledger.",
      },
      tifa: {
        id: "tifa",
        deskNumber: "02",
        name: "Tifa",
        role: "Penulis Naskah",
        accentColor: "#e0533c",
        state: "on_fire",
        bubbleText: "Hook B paling kuat!",
        summary: "Membuat 3 versi hook (A/B/C) dan skrip penuh gaya cepat Kiko & Bara.",
      },
      rohan: {
        id: "rohan",
        deskNumber: "03",
        name: "Rohan",
        role: "Sutradara Visual",
        accentColor: "#3fa35b",
        state: "working",
        bubbleText: "Cut ke close-up Kiko!",
        summary: "Menyusun 16 scene Hybrid 2.5D dengan hard-cut 1–3 detik.",
      },
      marika: {
        id: "marika",
        deskNumber: "04",
        name: "Marika",
        role: "Audio & SFX",
        accentColor: "#f7c948",
        state: "idle",
        bubbleText: "Siap mix Edge-TTS!",
        summary: "Menunggu approval naskah untuk generate voiceover & SFX kartun.",
      },
      ekko: {
        id: "ekko",
        deskNumber: "05",
        name: "Ekko",
        role: "Video Editor & Render",
        accentColor: "#d95b43",
        state: "idle",
        bubbleText: "Rig Remotion standby",
        summary: "Template Hybrid 2.5D Three.js siap render 1080×1920.",
      },
      evelyn: {
        id: "evelyn",
        deskNumber: "06",
        name: "Evelyn",
        role: "Manajer Sosmed",
        accentColor: "#9b6bff",
        state: "working",
        bubbleText: "Siapkan 4 caption!",
        summary: "Menyusun draf judul SEO YT Shorts & caption TikTok/IG/FB.",
      },
    },
    deliverables: {
      nolanIdeas: [
        {
          title: "Parkir Motor Harus Pakai Password WiFi",
          angle: "Kiko buru-buru beli gorengan, tapi Pak Kumis (Satpam) minta password huruf besar-kecil + simbol.",
          score: 94,
          status: "Dipilih",
        },
        {
          title: "Antre Seblak Pakai Sistem Nomor Saham",
          angle: "Level pedas naik-turun tiap 5 detik kayak grafik kripto.",
          score: 88,
          status: "Cadangan",
        },
        {
          title: "Lomba 17-an Panjat Pinang Virtual",
          angle: "Warga distrik panjat tiang WiFi biar sinyal penuh.",
          score: 85,
          status: "Cadangan",
        },
      ],
      tifaHooks: [
        {
          label: "A",
          text: "Pernah gak lo mau parkir motor tapi malah disuruh login dulu?",
          score: 84,
        },
        {
          label: "B",
          text: "Di distrik ini, parkir motor 2 menit aja harus masukin password WiFi 16 karakter!",
          score: 94,
          isWinner: true,
        },
        {
          label: "C",
          text: "Pak Kumis bikin aturan parkir paling ribet sedunia, Kiko langsung stres!",
          score: 87,
        },
      ],
      tifaScript: [
        "[00-03s · KIKO (Kaget Melotot)] Di distrik ini, parkir motor 2 menit aja harus masukin password WiFi 16 karakter!",
        "[03-08s · PAK KUMIS (Satpam)] 'Maaf dek, huruf besar, angka, simbol, sama nama mantan pertama.'",
        "[08-18s · KIKO (Keringat Dingin)] Gue cuma mau beli tahu bulat lima ribu, Pak! Ini parkir apa bikin akun bank?!",
        "[18-34s · MONTASE ABSURD] Kiko ngetik di palang parkir pakai kalkulator, gagal 3x, motornya malah ke-lock 30 menit.",
        "[34-45s · BARA (Wajah Datar)] 'Ko, itu motor lo belum distandar. Dan lo parkir di depan warung yang tutup.'",
        "[45-52s · KIKO (Pasrah + 1 Tetes Air Mata)] 'Pantesan password-nya gak masuk-masuk...'",
      ],
      rohanScenes: [
        {
          timeRange: "00–03s",
          location: "3D Trotoar & Palang Parkir Distrik",
          character: "Kiko (Kupluk Kuning)",
          expressionOrPose: "Kaget Melotot · Zoom Punch",
          camera: "Close-up Whip Pan",
          highlightText: "PASSWORD 16 KARAKTER!",
        },
        {
          timeRange: "03–08s",
          location: "3D Pos Satpam Low-Poly",
          character: "Pak Kumis (Topi Biru Satpam)",
          expressionOrPose: "Tangan Melipat · Pede",
          camera: "Low-angle Hero Shot",
          highlightText: "HURUF BESAR + SIMBOL",
        },
        {
          timeRange: "08–16s",
          location: "3D Depan Gerobak Tahu Bulat",
          character: "Kiko",
          expressionOrPose: "Marah Berapi-api",
          camera: "Shake Hard-Cut",
          highlightText: "BELI TAHU 5 RIBU!",
        },
        {
          timeRange: "34–45s",
          location: "3D Halaman Warung Tutup",
          character: "Bara (Topi Terbalik)",
          expressionOrPose: "Datar · Tangan di Saku",
          camera: "Static Deadpan Medium",
          highlightText: "WARUNGNYA TUTUP, KO.",
        },
      ],
      marikaAudio: {
        voiceId: "id-ID-ArdiNeural (Fast Energetic)",
        tempo: "+12% · Komedi Cepat",
        bgm: "Quirky Pizzicato Loop (Royalty-Free)",
        sfxList: ["Record Scratch", "Vine Boom Soft", "Keyboard Clack", "Sad Trombone Mini"],
        wordTimestampsCount: 118,
      },
      ekkoRender: {
        resolution: "1080 × 1920 (9:16 · 30fps)",
        engine: "Remotion + @remotion/three (Hybrid 2.5D)",
        progress: 0,
        estimatedSizeMb: 18.4,
        statusNote: "Menunggu approval Titik Cek 1 sebelum masuk antrean worker laptop.",
      },
      evelynCaptions: [
        {
          platform: "YouTube Shorts",
          title: "Parkir Motor Pakai Password 16 Karakter?! 😂 #Distriklol",
          caption: "Kiko cuma mau beli tahu bulat tapi malah ketemu Pak Kumis mode security bank. Menurut lo aturan parkir paling ribet yang pernah lo temuin apa?",
          hashtags: "#Distriklol #AnimasiLucu #KomediIndonesia #Shorts",
        },
        {
          platform: "TikTok",
          caption: "POV: parkir 2 menit serasa daftar m-banking 😭😂 #distriklol #animasilucu #komediabsurd #fyp",
          hashtags: "#distriklol #animasilucu #komediabsurd #fyp",
        },
        {
          platform: "Instagram Reels",
          caption: "Plot twist di detik terakhir bikin Kiko pengen pindah distrik. Tag temen lo yang sering lupa password!",
          hashtags: "#Distriklol #ReelsLucu #KomediLokal #Animasi25D",
        },
        {
          platform: "Facebook Reels",
          caption: "Niat beli tahu bulat, malah ujian password sama Pak Kumis 😂 Tonton sampai habis biar kena plot twist-nya!",
          hashtags: "#Distriklol #VideoLucu #AnimasiIndonesia",
        },
      ],
    },
  },
  lunavault: {
    slug: "lunavault",
    name: "LunaVault",
    tagline: "Konspirasi & Misteri · Documentary Collage",
    styleLabel: "Papan Arsip Gelap + Benang Merah + Sang Arsiparis",
    accentColor: "#e0533c",
    totalFinishedVideos: 9,
    episodeCode: "BERKAS #012",
    episodeTitle: "Sinyal Radio Angka Misterius yang Mengudara 40 Tahun",
    progressPercent: 85,
    waitingApproval: true,
    approvalCheckpoint: "Titik Cek 2 · Preview Video Ekko & Caption Evelyn",
    metrics: {
      hookScore: 96,
      ideaStock: 8,
      sceneCount: 14,
      durationSec: 58,
      hypeScore: 95,
      publishedCount: 8,
      revisionCount: 0,
    },
    employees: {
      boss: {
        id: "boss",
        deskNumber: "BOS",
        name: "Bos (CEO)",
        role: "Pemberi Misi & Approver",
        accentColor: "#f7c948",
        state: "waiting_approval",
        bubbleText: "Approve Berkas #012!",
        summary: "Preview video 9:16 & 4 caption siap ditinjau sebelum tayang.",
      },
      nolan: {
        id: "nolan",
        deskNumber: "01",
        name: "Nolan",
        role: "Kepala Riset & Ide",
        accentColor: "#3da5d9",
        state: "done",
        bubbleText: "Arsip UVB-76 aman!",
        summary: "Riset selesai & lolos pengecekan anti-duplikat LunaVault.",
      },
      tifa: {
        id: "tifa",
        deskNumber: "02",
        name: "Tifa",
        role: "Penulis Naskah",
        accentColor: "#e0533c",
        state: "done",
        bubbleText: "Skrip 58s terkunci!",
        summary: "Naskah dokumenter Sang Arsiparis dengan closing pemancing diskusi.",
      },
      rohan: {
        id: "rohan",
        deskNumber: "03",
        name: "Rohan",
        role: "Sutradara Visual",
        accentColor: "#3fa35b",
        state: "done",
        bubbleText: "Benang merah selesai!",
        summary: "14 scene papan arsip, kliping koran, stempel RAHASIA & REDACTED.",
      },
      marika: {
        id: "marika",
        deskNumber: "04",
        name: "Marika",
        role: "Audio & SFX",
        accentColor: "#f7c948",
        state: "done",
        bubbleText: "Audio berhasil di-mix!",
        summary: "Voiceover berat-tenang + static radio & ambient noir siap.",
      },
      ekko: {
        id: "ekko",
        deskNumber: "05",
        name: "Ekko",
        role: "Video Editor & Render",
        accentColor: "#d95b43",
        state: "on_fire",
        bubbleText: "Render 92%... hampir!",
        summary: "Rendering film grain + motion graphics Documentary Collage 1080×1920.",
      },
      evelyn: {
        id: "evelyn",
        deskNumber: "06",
        name: "Evelyn",
        role: "Manajer Sosmed",
        accentColor: "#9b6bff",
        state: "done",
        bubbleText: "Siap tayang, Boss!",
        summary: "Paket judul & caption misteri siap untuk 4 platform.",
      },
    },
    deliverables: {
      nolanIdeas: [
        {
          title: "Sinyal Radio Angka 4625 kHz Selama 40 Tahun",
          angle: "Stasiun dengung misterius yang sesekali berhenti lalu membacakan kode nama.",
          score: 96,
          status: "Dipilih",
        },
        {
          title: "Pulau Hantu di Peta Pelayaran Resmi Abad 19",
          angle: "Pulau Sandy yang muncul di peta dunia selama 100 tahun padahal tidak pernah ada.",
          score: 91,
          status: "Cadangan",
        },
      ],
      tifaHooks: [
        {
          label: "A",
          text: "Tahukah kamu ada frekuensi radio yang terus berdengung sejak tahun 1982?",
          score: 88,
        },
        {
          label: "B",
          text: "Berkas nomor 012 dibuka... Sejak 1982, sebuah frekuensi radio terus berbunyi tanpa ada negara yang mengaku memilikinya.",
          score: 96,
          isWinner: true,
        },
        {
          label: "C",
          text: "Jangan dengarkan frekuensi 4625 kHz sendirian tengah malam.",
          score: 89,
        },
      ],
      tifaScript: [
        "[00-04s · SANG ARSIPARIS (Map Arsip)] Berkas nomor 012 dibuka... Sejak 1982, frekuensi 4625 kHz terus berdengung 24 jam tanpa henti.",
        "[04-16s · PAPAN ARSIP + PETA SEPIA] Para peneliti radio amatir menjulukinya 'The Buzzer'. Tidak ada iklan, tidak ada musik.",
        "[16-32s · SANG ARSIPARIS (Membenarkan Kacamata)] Sampai suatu malam, dengung itu berhenti... dan suara manusia membacakan deretan angka serta kode nama.",
        "[32-48s · KLIPING KORAN + REDACTED] Koordinat pemancarnya pernah berpindah secara misterius, namun tujuannya tetap berstatus RAHASIA.",
        "[48-58s · SANG ARSIPARIS (Telunjuk di Bibir)] Menurutmu, ini cuma peninggalan uji sinyal biasa… atau pesan aktif yang memang sengaja disembunyikan?",
      ],
      rohanScenes: [
        {
          timeRange: "00–04s",
          location: "Papan Arsip Gelap · Header LUNAVAULT // BERKAS #012",
          character: "Sang Arsiparis",
          expressionOrPose: "Memegang Map Arsip · Kacamata Berkilau",
          camera: "Slow Push-In + Film Grain",
          highlightText: "BERKAS #012 DIBUKA",
        },
        {
          timeRange: "04–16s",
          location: "Peta Sepia + Benang Merah Investigasi",
          character: "Siluet Arsiparis",
          expressionOrPose: "Menunjuk Peta Bukti",
          camera: "Pan Mengikuti Benang Merah",
          highlightText: "FREKUENSI 4625 kHz",
        },
        {
          timeRange: "16–32s",
          location: "Waveform Radio + Kotak REDACTED",
          character: "Sang Arsiparis",
          expressionOrPose: "Membenarkan Kacamata 1 Jari",
          camera: "Dramatic Cut + Stempel RAHASIA",
          highlightText: "SUARA KODE MISTERIUS",
        },
        {
          timeRange: "48–58s",
          location: "Latar Noir + Bulan Sabit Perak",
          character: "Sang Arsiparis",
          expressionOrPose: "Jari Telunjuk di Bibir",
          camera: "Fade to Silhouette",
          highlightText: "KEBETULAN ATAU DISENGACA?",
        },
      ],
      marikaAudio: {
        voiceId: "id-ID-ArdiNeural (Deep Documentary -8% Pitch)",
        tempo: "-6% · Tenang & Misterius",
        bgm: "Dark Drone Analog Tape (Royalty-Free)",
        sfxList: ["Radio Static Tuning", "Paper Folder Flip", "Stamp Thud", "Low Sub-Bass Hit"],
        wordTimestampsCount: 109,
      },
      ekkoRender: {
        resolution: "1080 × 1920 (9:16 · 30fps)",
        engine: "Remotion Documentary Collage + Film Grain",
        progress: 92,
        estimatedSizeMb: 21.7,
        statusNote: "Render 92% selesai — preview siap dicek di Titik Cek 2.",
      },
      evelynCaptions: [
        {
          platform: "YouTube Shorts",
          title: "LUNAVAULT // BERKAS #012: Sinyal Radio 40 Tahun Tanpa Pemilik",
          caption: "Sejak 1982, frekuensi 4625 kHz terus mengirim dengung misterius. Menurutmu, ini cuma kebetulan atau pesan rahasia yang masih aktif?",
          hashtags: "#LunaVault #MisteriSejarah #Konspirasi #Shorts",
        },
        {
          platform: "TikTok",
          caption: "Berkas #012 dibuka. 40 tahun berdengung tanpa ada yang mengaku... tulis teorimu di komentar 👇 #lunavault #misteri #faktaunik #konspirasi",
          hashtags: "#lunavault #misteri #faktaunik #konspirasi",
        },
        {
          platform: "Instagram Reels",
          caption: "Arsip radio paling misterius di dunia masih mengudara sampai hari ini. Kamu tim kebetulan atau tim rahasia negara?",
          hashtags: "#LunaVault #ArsipMisteri #DocumentaryShorts",
        },
        {
          platform: "Facebook Reels",
          caption: "Berkas #012: Sinyal radio misterius sejak 1982 yang tiba-tiba membacakan kode angka. Menurutmu ini apa?",
          hashtags: "#LunaVault #MisteriDunia #Storytelling",
        },
      ],
    },
  },
};
