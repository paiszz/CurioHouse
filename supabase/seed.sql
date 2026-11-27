-- CurioHouse — Phase 1D.1 Foundation Seed Data (Idempotent)
--
-- Seeds ONLY foundational static metadata required by the studio:
-- 1. Two official content channels (Distriklol & LunaVault) with Channel DNA from docs/PRD.md.
-- 2. Boss + 6 CurioHouse employees in `agent_states`, ALL initialized to clean `idle` state.
--
-- Deliberately does NOT seed fake episodes, fake ideas, or fake production progress.

insert into public.channels (
  slug,
  name,
  style_type,
  tone_prompt,
  voice_id,
  character_manifest_json
)
values
  (
    'distriklol',
    'Distriklol',
    'hybrid_25d',
    'Komedi absurd Bahasa Indonesia santai (gue/lo), tempo cepat, format "Di distrik ini...", konflik konyol, montase usaha absurd, dan callback plot twist dengan hard-cut 1-3 detik.',
    'id-ID-ArdiNeural',
    '{
      "style": "Hybrid 2.5D (3D low-poly world + 2D expressive cartoon cutouts)",
      "characters": [
        {
          "id": "kiko",
          "name": "Kiko",
          "role": "Tokoh Utama — Si Polos & Langganan Apes",
          "visual": "Rambut jabrik gelap, kupluk kuning mencolok, hoodie biru cerah, celana joger gelap",
          "expressions": ["datar", "kaget_melotot", "mata_bintang", "nangis_1_tetes", "marah_berapi", "keringat_dingin", "senyum_pede", "pasrah"]
        },
        {
          "id": "bara",
          "name": "Bara",
          "role": "Sahabat — Si Santai & Penjatuh Punchline",
          "visual": "Hoodie merah marun, topi bisbol terbalik, tangan di saku, wajah datar"
        },
        {
          "id": "pak_kumis",
          "name": "Pak Kumis",
          "role": "Template NPC Warga Distrik",
          "visual": "Bapak-bapak berkumis tebal dengan aksesoris berganti (Pak RT, Penjual, Satpam, Bos/Kasir)"
        }
      ]
    }'::jsonb
  ),
  (
    'lunavault',
    'LunaVault',
    'documentary_collage',
    'Storytelling misteri, konspirasi sejarah, dan anomali sains Bahasa Indonesia. Suara berat tenang, tempo dokumenter, opening "Berkas nomor XXX dibuka...", closing pemancing diskusi.',
    'id-ID-ArdiNeural',
    '{
      "style": "Documentary Collage / Dark Motion Graphics (papan arsip gelap, benang merah, REDACTED, stempel RAHASIA, film grain)",
      "characters": [
        {
          "id": "sang_arsiparis",
          "name": "Sang Arsiparis",
          "role": "Narator Tunggal Anonim",
          "visual": "Ilustrasi 2D flat-noir, mantel panjang gelap, pin bulan sabit perak, kacamata bulat berkilau putih, sarung tangan hitam",
          "poses": ["memegang_map_arsip", "membenarkan_kacamata", "menunjuk_papan_bukti", "telunjuk_di_bibir", "siluet_gelap"]
        }
      ]
    }'::jsonb
  )
on conflict (slug) do update set
  name = excluded.name,
  style_type = excluded.style_type,
  tone_prompt = excluded.tone_prompt,
  voice_id = excluded.voice_id,
  character_manifest_json = excluded.character_manifest_json,
  updated_at = now();

insert into public.agent_states (
  agent_id,
  name,
  state,
  bubble_text,
  current_episode_id
)
values
  ('boss', 'Bos (CEO)', 'idle', 'Siap memberi misi.', null),
  ('nolan', 'Nolan', 'idle', 'Standby riset ide.', null),
  ('tifa', 'Tifa', 'idle', 'Standby penulisan naskah.', null),
  ('rohan', 'Rohan', 'idle', 'Standby storyboard visual.', null),
  ('marika', 'Marika', 'idle', 'Standby audio & SFX.', null),
  ('ekko', 'Ekko', 'idle', 'Standby render video.', null),
  ('evelyn', 'Evelyn', 'idle', 'Standby publikasi sosmed.', null)
on conflict (agent_id) do update set
  name = excluded.name,
  updated_at = now();
