# AGENTS.md — CurioHouse Workspace Rules

This file defines the mandatory rules for all AI agents working in the **CurioHouse** repository. Always consult `docs/PRD.md` and `docs/BLUEPRINT.md` as the source of truth before implementing features.

---

## 1. Project Identity
* **Office / App Name:** `CurioHouse`
* **Production Domain:** `https://curiohouse.ridwanfaiz.web.id` (PWA for Mobile + 2-Column Command Center for Desktop)
* **Content Accounts (Bahasa Indonesia):**
  * **`Distriklol`** — Absurd comedy/meme shorts, **Hybrid 2.5D** style (3D low-poly world via Three.js + 2D expressive cartoon cutouts: **Kiko**, **Bara**, **Pak Kumis**).
  * **`LunaVault`** — Conspiracy & mystery storytelling shorts, **Documentary Collage / Dark Motion Graphics** style (consistent 2D flat-noir narrator: **Sang Arsiparis**).
* **6 Pixel Employees + Boss:**
  * **Bos (CEO):** Mission giver & Human-in-the-Loop Approver
  * **1. Nolan:** Kepala Riset & Ide (`yt-dlp` + anti-duplikat)
  * **2. Tifa:** Penulis Naskah (3 versi hook A/B/C + scoring)
  * **3. Rohan:** Sutradara Visual (JSON storyboard per 1–3 detik)
  * **4. Marika:** Audio & SFX (`Edge-TTS` + `FFmpeg`)
  * **5. Ekko:** Video Editor & Rendering (`Remotion` + `Three.js` + `FFmpeg`)
  * **6. Evelyn:** Manajer Sosmed (YouTube Shorts, TikTok, Instagram Reels, Facebook Reels; `n8n` in Phase 3)

---

## 2. Step-by-Step Workflow & Manual Git Policy (MANDATORY)
* **Incremental Delivery:** Work strictly step-by-step in small, verifiable milestones (Phase 1A → 1B → 1C → 1D → 1E → Phase 2, etc.). Never bundle multiple large features or phases into a single leap.
* **Manual Git Commits ONLY:** **NEVER run `git commit` or `git push` on behalf of the user.** The user manages commits and pushes manually.
* After completing each milestone, always provide concise, ready-to-run `git add`, `git commit -m "..."`, and `git push` instructions for the user.

---

## 3. UI/UX & Aesthetic Lock (MANDATORY)
* Apply `impeccable` UI/UX craft for clean spacing, responsive ergonomics (Mobile PWA + Desktop 2-column Command Center), and clear visual hierarchy.
* **HARD AESTHETIC RULE:** The `CurioHouse` isometric office canvas, 6 pixel characters, speech bubbles, fire/working effects, and Top/Bottom Kairosoft HUD **MUST strictly preserve the retro pixel-art Kairosoft (*Game Dev Story*) aesthetic** (`image-rendering: pixelated`, crisp retro borders, retro pixel HUD feel). **NEVER** replace or dilute the Kairosoft pixel-art office/HUD into generic modern SaaS cards.

---

## 4. Technical & AI Routing Standards
* **3-Tier Server-Side AI Auto-Fallback:** All LLM calls must go through a unified server-side router with automatic fallback on rate limits (`429`) or provider errors:
  1. `GEMINI_API_KEY` (Primary)
  2. `GROQ_API_KEY` (Fallback 1)
  3. `OPENROUTER_API_KEY` (Fallback 2)
* **Stack Boundaries:**
  * `web/` (Next.js App Router + PWA on Vercel): UI, auth, Supabase Realtime, and text-based agents (Nolan, Tifa, Rohan, Evelyn).
  * `worker/` (Local laptop, later VPS): CLI/heavy workloads (`yt-dlp`, `Edge-TTS`, `FFmpeg`, `Remotion`).
  * `video/` (Phase 2): Remotion + `@remotion/three` templates for `Distriklol` and `LunaVault`.
  * Reserve `n8n` for Phase 3 auto-publishing, `9Router` for future 24/7 VPS deployment, and `Whisper` only when custom/cloned voices are added.

---

## 5. Security Standards (`security-audit` — MANDATORY)
* **CEO Gate:** Every page and `/api/*` endpoint must be protected by CEO PIN/Auth using `HttpOnly`, `Secure`, `SameSite=Lax` cookies.
* **Zero Secret Leakage:** Never commit `.env` or `.env.local`, and never expose `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, or `SUPABASE_SERVICE_ROLE_KEY` to client-side code.
* **Database Safety:** Enforce Supabase Row Level Security (RLS) on all tables.
* **Command Injection Prevention:** Any invocation of `yt-dlp` or `FFmpeg` in `worker/` must validate URLs against a strict domain allowlist (`youtube.com`, `youtu.be`, `tiktok.com`, `instagram.com`) and execute via argument arrays (`execFile` / `spawn`)—never interpolated shell strings.
