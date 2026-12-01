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
* **VISUAL DIRECTION — MODERN ISOMETRIC CREATIVE OFFICE:**
  * Preserve a **high-resolution pixel-art aesthetic** set inside a **Modern Isometric Creative Office** (warm, professional, and lively creative studio atmosphere).
  * **Environment & Materials:** Light oak flooring, warm ivory walls, charcoal outer backdrop, modern minimalist wood & muted neutral furniture, large glass windows & glass partitions, natural lighting, and subtle ambient shadows.
  * **Distinctive Workstations:** Unique, role-tailored creative workstations for all 6 AI employees (**Nolan, Tifa, Rohan, Marika, Ekko, Evelyn**) plus an executive **CEO/Boss** zone, common lounge area, and coffee corner.
  * **Design Tokens:** Charcoal background (`#1E1F24`), light oak floor (`#DFC49F`), warm ivory wall (`#F6F1E7`), modern wood & muted neutral furniture (`#C29B70` / `#6E747E`), muted blue accent (`#4E7EA8`), approval yellow (`#E6B84C`), success green (`#4F9A6A`), and muted red error (`#C85A53`).
  * **Typography Balance:** Use `Press Start 2P` strictly for limited pixel/display accents (studio title, compact badges, HUD counters, status tags); use `Plus Jakarta Sans` for all readable UI labels, scripts, storyboards, and captions, and `JetBrains Mono` for technical metadata/timestamps.
  * **NEVER** degrade the studio into generic flat SaaS cards or lose the high-resolution pixel-art creative office identity.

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
* **Zero Secret Leakage:** Never commit `.env` or `.env.local`, and never expose `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `SUPABASE_SECRET_KEY`, or `SUPABASE_SERVICE_ROLE_KEY` to client-side code.
* **Database Safety:** Enforce Supabase Row Level Security (RLS) on all tables.
* **Command Injection Prevention:** Any invocation of `yt-dlp` or `FFmpeg` in `worker/` must validate URLs against a strict domain allowlist (`youtube.com`, `youtu.be`, `tiktok.com`, `instagram.com`) and execute via argument arrays (`execFile` / `spawn`)—never interpolated shell strings.

---

## 6. Documentation Governance & Source-of-Truth Rules (MANDATORY)
* **Read Before Acting:** Always read `docs/PRD.md` and `docs/BLUEPRINT.md` before starting any task that affects product behavior, visual direction, data contracts, or technical architecture.
* **Clear Ownership (No Duplication):**
  * `docs/PRD.md` is the authoritative source of truth for **product requirements**, channel identity, UX expectations, acceptance criteria, and high-level feature/roadmap status.
  * `docs/BLUEPRINT.md` is the authoritative source of truth for **technical architecture**, data flow, module boundaries, schema/contracts, and testing strategy.
  * **Code & Tests as Proof:** Actual source code and passing test suites are the authoritative proof of implementation status.
  * Use cross-references between documents instead of duplicating detailed specifications.
* **Strict Status Separation:** Never mix or conflate `PLANNED DESIGN`, `IMPLEMENTED`, `VERIFIED`, and `DEFERRED FEATURES`. Never assume planned or deferred items already exist in code; always verify against actual source files.
* **Cross-Layer Contract Alignment (`cameraPlan`):** Any change to the optional Distriklol `cameraPlan` contract (enums, numeric bounds, `subBeats` cap, or field names) MUST stay synchronized across all three layers (`web/`, `worker/`, and `video/`), their unit tests, and `docs/BLUEPRINT.md`.
* **Keep Docs Synchronized:** Whenever approved product requirements or technical architecture change, update `docs/PRD.md` and/or `docs/BLUEPRINT.md` accordingly so documentation stays aligned with the codebase.
