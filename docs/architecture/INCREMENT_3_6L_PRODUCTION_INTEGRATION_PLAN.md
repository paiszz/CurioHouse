# INCREMENT 3.6L — Hybrid 2.5D Production Integration Plan & Architecture Audit

> **Status:** `ARCHITECTURE PLAN — STRICT READ-ONLY (NOT IMPLEMENTED)`  
> **Git Baseline:** `main` @ `b54ac025a39715bca31ca2f730b421d651ceeaa1` (`HEAD === origin/main`, clean working tree)  
> **Readiness Verdict:** **`BLOCKED BY PREREQUISITES`** *(Hybrid 2.5D engine & contracts are verified offline, but Production multi-speaker `speakerTimeline` source and feature-flagged wiring are not yet implemented — NOT ready for Production rollout)*

**Epistemic Tagging Legend:**
- **`[VERIFIED]`** — Confirmed directly from repository source code.
- **`[FINDING]`** — Observed from prior executed validation/tests (Increments 3.6A–3.6K).
- **`[PROPOSED]`** — Architecture design recommendation (NOT implemented).
- **`[ASSUMPTION]`** — Explicit engineering estimate or assumption (NOT measured benchmark).
- **`[OPEN QUESTION]`** — Requires explicit Owner decision before implementation.

---

## 1. Executive Summary

- **`[VERIFIED]`** Production currently renders Distriklol episodes with legacy `DistriklolComposition` (Composition ID `"Distriklol"`) and LunaVault episodes with `LunaVaultComposition`, mapped strictly via `CHANNEL_COMPOSITION_MAP` in `worker/src/ekko/contracts.py#L38-L55` and registered in `video/src/Root.tsx#L95-L180`.
- **`[FINDING]`** The Hybrid 2.5D engine (`video/src/distriklol/hybrid25d/`) has completed Increments 3.6A–3.6K, passing `video` TypeScript typecheck, `101 / 101` automated tests, offline `prepare_render_workspace()` E2E verification, `1080×1920 @ 30 FPS` visual validation (Stage 1–3), and `snap_zoom_in` Trio framing polish.
- **`[VERIFIED]`** Cross-layer optional contracts (`timeline[i].visibleActors`, `timeline[i].assets.visibleActorAssets`, top-level `RenderProps.speakerTimeline`) are already implemented across `web/`, `worker/`, and `video/` while preserving `schemaVersion: 1`.
- **`[FINDING]`** Two critical prerequisites remain before Production rollout:
  1. **Feature-flagged engine selection & Production composition registration** (`WORKER_DISTRIKLOL_HYBRID25D_ENABLED`, default `false`) are not yet implemented.
  2. **Production `speakerTimeline` source** does not yet exist (`WORKER_VOICE_DIRECTION_ENABLED=false`, Marika generates single-voice `timestamps.json` with word boundaries only). Without a verified speaker source, Hybrid 2.5D intentionally fails closed (`REST` mouths).
- **`[PROPOSED]`** Adopt a **fail-closed, Worker-configured feature flag** (`WORKER_DISTRIKLOL_HYBRID25D_ENABLED`, default `false`) scoped exclusively to `distriklol`, pinned per-job at claim/start time, with `Distriklol` (`legacy_v1`) preserved as the Production default and instant rollback target.

---

## 2. Current Architecture (`[VERIFIED]`)

### 2.1 Video Compositions (`video/src/Root.tsx` & `video/src/contracts.ts`)
- **`[VERIFIED]`** `video/src/Root.tsx#L98-L177` registers:
  - Production/smoke compositions consuming `RenderProps` (`schemaVersion: 1`): `BaseSmokeComposition`, `AssetSmokeComposition`, `LunaVaultComposition`, `Distriklol` (`DistriklolComposition`).
  - Local prototype compositions: `DistriklolRigPrototype`, `DistriklolMultiCharPrototype`, `DistriklolHybrid3DProof`, `DistriklolHybrid3DMultiChar`.
  - **`Hybrid25DComposition` is NOT registered in `video/src/Root.tsx`.**
- **`[VERIFIED]`** `video/src/contracts.ts#L101-L131` defines `RenderProps` (`schemaVersion: 1`) with optional `timeline[i].visibleActors`, `timeline[i].assets.visibleActorAssets`, and top-level `speakerTimeline`.

### 2.2 Worker Pipeline (`worker/src/ekko/` & `worker/src/config.py`)
- **`[VERIFIED]`** `worker/src/ekko/contracts.py#L38-L55`:
  - `CHANNEL_COMPOSITION_MAP = {"distriklol": "Distriklol", "lunavault": "LunaVaultComposition"}`.
  - `resolve_composition_id_for_channel(channel_slug)` maps channel slugs strictly and raises `PermanentJobError` on unknown slugs.
- **`[VERIFIED]`** `worker/src/ekko/handler.py#L104-L296` (`create_ekko_render_handler`):
  1. Checks `ctx.lease_lost_event`, `ctx.cancel_event`, `ctx.shutdown_event`, and rejects forbidden shell/path keys in `payload_json`.
  2. Loads & validates `EpisodeRenderInput` via `fetch_episode_render_input()`.
  3. Resolves `composition_id = resolve_composition_id_for_channel(ep_input.channel_slug)` (`#L143`).
  4. Hydrates Marika `final_audio.mp3` + `timestamps.json` via `hydrate_marika_artifacts()`.
  5. Calls `prepare_render_workspace()` (`worker/src/ekko/render_prep.py#L73-L201`): `normalize_scene_timeline()` → `AssetResolver.stage_for_render()` → `build_render_props()` → `write_render_props_json()`.
  6. Executes `render_remotion_video()` (`worker/src/ekko/remotion_runner.py`, `node` directly on `remotion-cli.js`, `shell=False`, `WindowsJobObjectContainment`, lease-aware timeout `< job_timeout_sec`).
  7. Enforces strict FFprobe QA (`h264`, `yuv420p`, `bt709`, `1080×1920`, `30 FPS`, `aac`, A/V drift `<= 0.5s`, size `<= 100 MB`).
  8. Uploads MP4 to private Storage `{channel_slug}/{episode_id}/video/final_video.mp4` (`upsert=true`) and returns metadata for `WorkerPoller` atomic completion (`worker_complete_render_job` with fencing token).
- **`[VERIFIED]`** `worker/src/config.py#L57-L137`: `WorkerConfig` is a frozen dataclass loaded once at startup via `from_env()`, with strict `_parse_bool()` raising `ValueError` on invalid boolean values.

### 2.3 Current Production Rendering Flow (`[VERIFIED]`)

```mermaid
flowchart LR
  CEO["CEO Web Studio (POST /api/worker/jobs, maxAttempts=1)"] --> POLL["WorkerPoller (Lease + Fencing Token + Heartbeat)"]
  POLL --> HANDLER["Ekko handle_render_job()"]
  HANDLER --> MAP["resolve_composition_id_for_channel()"]
  MAP -->|"distriklol"| LEG["Distriklol (DistriklolComposition)"]
  MAP -->|"lunavault"| LV["LunaVaultComposition"]
  HANDLER --> HYD["hydrate_marika_artifacts() (final_audio.mp3 + timestamps.json)"]
  HYD --> PREP["prepare_render_workspace() (normalize + stage + render_props.json)"]
  PREP --> REM["render_remotion_video() (node remotion-cli.js, concurrency=1)"]
  LEG --> REM
  LV --> REM
  REM --> QA["FFprobe Strict QA"]
  QA --> UP["Upload Private Storage final_video.mp4"]
  UP --> ATOMIC["Atomic RPC worker_complete_render_job (fencing token)"]
```

---

## 3. Integration Readiness Assessment

| Component | Status | Evidence |
|---|---|---|
| **Hybrid 2.5D Engine (`adapter.ts`, `cameraMapping.ts`, `speakerGating.ts`, `environmentRegistry.ts`, `svgTextureCache.ts`)** | `READY (OFFLINE VERIFIED)` | `[FINDING]` `101 / 101` video tests PASS, Stage 1–3 visual renders PASS, 3.6K Trio `snap_zoom_in` polish PASS. |
| **Cross-Layer `visibleActors` Contract (`web/`, `worker/`, `video/`)** | `READY` | `[VERIFIED]` Implemented in Increment 3.6I-A (`efa99a9`), `schemaVersion: 1` preserved. |
| **Multi-Character Asset Staging (`AssetResolver` + `visibleActorAssets`)** | `READY` | `[VERIFIED]` Implemented in Increment 3.6I-B (`c585087`), `34 / 34` worker Ekko tests PASS. |
| **Hybrid 2.5D `RenderProps` Integration & Cast-Gated Visemes** | `READY` | `[VERIFIED]` Implemented in Increment 3.6I-C (`f05a6d3`), offline `prepare_render_workspace()` E2E PASS. |
| **Production Composition Registration (`video/src/Root.tsx`)** | `NOT IMPLEMENTED` | `[VERIFIED]` `Hybrid25DComposition` not registered in `Root.tsx`. |
| **Engine Switch / Feature Flag (`worker/`)** | `NOT IMPLEMENTED` | `[VERIFIED]` `CHANNEL_COMPOSITION_MAP` hardcodes `"distriklol": "Distriklol"`. |
| **Production `speakerTimeline` Source (`Marika` / `Tifa` / Diarization)** | `NOT IMPLEMENTED (BLOCKER FOR LIP-SYNC)` | `[VERIFIED]` `timestamps.json` only has word boundaries (`words[]`); `WORKER_VOICE_DIRECTION_ENABLED=false`. |

---

## 4. Renderer Selection Design (`[PROPOSED]`)

- **`[PROPOSED]`** Register a new Production-ready composition ID in `video/src/Root.tsx` named **`DistriklolHybrid25D`** backed by `Hybrid25DComposition` (keeping `"Distriklol"` / `DistriklolComposition` untouched as the default!).
- **`[PROPOSED]`** Extend `resolve_composition_id_for_channel(channel_slug, *, distriklol_hybrid25d_enabled: bool = False)` in `worker/src/ekko/contracts.py`:
  - `channel_slug == "lunavault"` → ALWAYS `"LunaVaultComposition"` (ignores Distriklol flag completely).
  - `channel_slug == "distriklol"` and `distriklol_hybrid25d_enabled is False` → `"Distriklol"` (`legacy_v1` default).
  - `channel_slug == "distriklol"` and `distriklol_hybrid25d_enabled is True` → `"DistriklolHybrid25D"`.
  - Any other `channel_slug` or non-boolean flag → raise `PermanentJobError` (fail-closed; zero silent fallback).

```mermaid
flowchart TD
  START["Ekko Job Start (Snapshot frozen WorkerConfig)"] --> CH{"Validate channel_slug"}
  CH -->|"lunavault"| LV["Select: LunaVaultComposition (Always)"]
  CH -->|"unknown / invalid"| ERR["Fail-Closed: PermanentJobError"]
  CH -->|"distriklol"| FLAG{"WORKER_DISTRIKLOL_HYBRID25D_ENABLED"}
  FLAG -->|"false (Default)"| LEG["Select: Distriklol (legacy_v1)"]
  FLAG -->|"true (Owner Enabled)"| HYB["Select: DistriklolHybrid25D (Hybrid 2.5D)"]
  FLAG -->|"invalid env value at boot"| BOOTERR["Startup Fail-Closed: ValueError"]
  LV --> PIN["Pin composition_id in job execution context"]
  LEG --> PIN
  HYB --> PIN
  PIN --> REM["Invoke Remotion CLI with pinned composition_id"]
```

---

## 5. Feature Flag Design (`[PROPOSED]`)

1. **Configuration Location:** `worker/.env` parsed by `WorkerConfig.from_env()` (`worker/src/config.py`) into frozen boolean field `distriklol_hybrid25d_enabled: bool = False`, read from env var **`WORKER_DISTRIKLOL_HYBRID25D_ENABLED`** (identical pattern to existing `voice_direction_enabled` in `worker/src/config.py#L134`).
2. **Authority:** Only the **Owner (CEO)** can change `worker/.env` and perform a controlled Worker restart (no Web UI self-mutating env flags, no automatic switching).
3. **Fail-Closed Parsing:** `_parse_bool()` (`worker/src/config.py#L57-L71`) strictly accepts only `true/false/1/0/yes/no/on/off` (empty → `False`). Any invalid value raises `ValueError` at Worker startup so the Worker refuses to start with ambiguous configuration.
4. **Job-Lifecycle Consistency & Mid-Render Isolation:**
   - Because `WorkerConfig` is a `@dataclass(frozen=True)` loaded once at Worker startup, editing `.env` on disk NEVER alters an active render job.
   - `handle_render_job()` resolves `composition_id` once at Step 1 (`#L143`), logs it, passes it to `render_remotion_video()`, and returns `compositionId` in the atomic completion payload — guaranteeing 100% traceability and immutability throughout the job lifecycle.
5. **Video Package Consumption:** `video/` does NOT read env vars directly; Remotion CLI receives the exact pinned `composition_id` argument from Ekko.

---

## 6. Speaker Timeline Source Design (`[PROPOSED]` & `[OPEN QUESTION]`)

> **Hard Constraint (`[VERIFIED]`):** Word timestamps (`timestamps.json -> words[]`) are **NOT** phoneme timestamps and **NEVER** prove speaker identity. `timeline[].character` and `scene.assets.characterId` are visual cast fields and **MUST NEVER** be used to infer speakers.

### 6.1 Evaluation of Candidate Sources

| Option | Data Produced | Timestamp Accuracy | Speaker Identity | Verification | Overlap Handling | Unknown / Missing Handling | Misattribution Risk |
|---|---|---|---|---|---|---|---|
| **A. Tifa Structured Dialogue + Marika Multi-Speaker Synthesis (`voice_direction.py` + `audio_assembly.py`)** | Per-turn audio segments concatenated by Marika with exact `(speaker, startSec, endSec)` | **Exact** (derived directly from synthesized segment durations + silence padding) | Canonical actor ID (`kiko`, `pak_kumis`, `bara`) or `"narrator"` | `verified: true` ONLY for canonical actor turns synthesized from explicit dialogue tags | Impossible by construction (sequential turn concatenation) | Narrator/untagged turns omitted or `verified: false` → `REST` | **Very Low** (deterministic, no ML guessing) |
| **B. Tifa Script Segmentation Only (without Marika multi-turn timing)** | Text-level speaker labels only | **Poor / Unverified** (cannot map accurately to single-stream TTS timing) | Canonical labels from script | Cannot safely set `verified: true` without forced alignment | N/A | Falls back to `REST` | **High** (timing drift causes wrong character to move mouth) |
| **C. Post-hoc ML Speaker Diarization (e.g., pyannote/WhisperX)** | Probabilistic speaker clusters (`SPEAKER_00`, `SPEAKER_01`) | Moderate (`±100–300ms`) | Anonymous clusters (does NOT know who is Kiko vs Pak Kumis on single-voice Edge-TTS!) | Requires manual cluster-to-actor mapping | Poor on single-voice TTS | Fails closed to `REST` | **Very High** (especially on single-voice Edge-TTS) |
| **D. Manual Verified Timeline (CEO / Editor JSON)** | Explicit `{ speaker, startSec, endSec, verified: true }` | Exact (human-verified) | Explicit canonical IDs | Human-verified (`verified: true`) | Rejected by validator / fail-closed | Absent → `REST` | **Low**, but non-scalable for automated daily production |

### 6.2 Recommendation (`[PROPOSED]`)
- **Primary Long-Term Architecture:** **Option A (Tifa structured dialogue tags → Marika multi-turn audio synthesis emitting `speakerSegments[]` in `timestamps.json` → Ekko `validate_speaker_timeline()` → `RenderProps.speakerTimeline`)**.
- **Interim Safe Behavior:** Until Option A is implemented and verified in a separate audio milestone (outside 3.6L), Production `RenderProps` will omit `speakerTimeline`, and Hybrid 2.5D will render all characters cleanly in **fail-closed `REST`** mode (zero false lip-sync).

### 6.3 Speaker Timeline Verification Flow (`[PROPOSED]`)

```mermaid
flowchart TD
  SRC["Audio / Timestamps Source"] --> HAS{"speakerSegments present?"}
  HAS -->|"No"| REST1["Omit speakerTimeline -> All Actors REST"]
  HAS -->|"Yes"| EKKO["Ekko validate_speaker_timeline()"]
  EKKO --> BOUNDS{"verified is bool & canonical actor & 0 <= start < end <= audio_dur?"}
  BOUNDS -->|"Invalid"| FAIL["Reject invalid segment / PermanentJobError"]
  BOUNDS -->|"Valid"| RP["Emit RenderProps.speakerTimeline"]
  RP --> GATE["Hybrid 2.5D evaluateHybrid25DSpeakerGating()"]
  GATE --> VER{"verified === true & active word & no overlap conflict?"}
  VER -->|"No"| REST2["Fail-Closed: activeSpeaker = none (All REST)"]
  VER -->|"Yes"| CAST{"Speaker in activeScene.visibleActors?"}
  CAST -->|"No"| REST3["Fail-Closed: speaker_not_in_cast (All REST)"]
  CAST -->|"Yes"| VIS["Activate Viseme + Speaking Pose for Speaker Only"]
```

---

## 7. Worker & Asset Pipeline Integration Design (`[PROPOSED]`)

- **`[VERIFIED]`** `prepare_render_workspace()` (`worker/src/ekko/render_prep.py#L73-L201`), `AssetResolver` (`worker/src/ekko/asset_resolver.py`), and `build_render_props()` (`worker/src/ekko/contracts.py`) ALREADY support:
  - Per-scene `visibleActors` (solo, duo, trio, explicit `[]`, omitted legacy).
  - Multi-character asset staging (`visibleActorAssets`) with zero silent fallback to Kiko and zero partial staging on missing assets.
  - Optional top-level `speakerTimeline` validation.
  - Full `schemaVersion: 1` compatibility (NO new schema version and NO database migration required!).
- **`[PROPOSED]`** Remaining Worker wiring needed in future implementation increment:
  1. Pass `config.distriklol_hybrid25d_enabled` into `resolve_composition_id_for_channel()` in `worker/src/ekko/handler.py#L143`.
  2. Optionally forward validated `speaker_timeline` from `hydrated.timestamps` (once Marika emits verified `speakerSegments` in a future audio milestone) into `prepare_render_workspace()` → `build_render_props()`.
  3. Zero changes to Worker lease, fencing token, heartbeat, quarantine, or `maxAttempts=1` governance!

---

## 8. Asset Pipeline Design (`[VERIFIED]` + `[PROPOSED]`)

- **`[VERIFIED]`** `AssetResolver.stage_for_render()` runs 2-phase staging (Phase 1: validate all scenes, actors, symlinks, file sizes, and destination collisions; Phase 2: copy deduplicated files). Any missing or unknown actor in `visibleActors` raises `PermanentJobError` with zero files written.
- **`[VERIFIED]`** `visibleActors: []` stages zero character assets (`visibleActorAssets: []`, `characterAsset: null`) without falling back to `scene.character` or Kiko.
- **`[VERIFIED]`** `Hybrid25DComposition` reads `pakKumisAccessoryVariant` from `activeScene.assets.visibleActorAssets` (even when Pak Kumis is not `scene.character`).

---

## 9. Channel Isolation (`[VERIFIED]` + `[PROPOSED]`)

- **Distriklol:** Hybrid 2.5D (`kiko`, `pak_kumis`, `bara`), multi-character staging, `cameraPlan`, `visibleActors`, `speakerTimeline`, gated behind `WORKER_DISTRIKLOL_HYBRID25D_ENABLED`.
- **LunaVault:** Documentary Collage (`Sang Arsiparis`), ALWAYS maps to `"LunaVaultComposition"`. `validateRohanOutput`, `validate_storyboard`, `validate_speaker_timeline`, `AssetResolver`, and `build_render_props` strictly strip/ignore Distriklol-only extensions for `lunavault`.

---

## 10. Rollback & Failure Recovery Design (`[PROPOSED]`)

- **Zero Automatic Fallback / Zero Automatic Retry:** In full compliance with CurioHouse governance (`maxAttempts=1` server-authoritative for `render`, no automatic engine downgrade).

| Failure Scenario | Immediate Behavior | Rollback Path | Approval & Governance |
|---|---|---|---|
| 1. Hybrid bundle failure | Job fails (`PermanentJobError`), `attempts=1/1`, lease released | Owner sets `WORKER_DISTRIKLOL_HYBRID25D_ENABLED=false`, restarts Worker, re-enqueues via CEO Web Studio | Explicit CEO approval |
| 2. Missing/unknown asset | `AssetResolver` raises `PermanentJobError` before copying any file | Fix storyboard/manifest or disable flag; manual CEO re-enqueue | Explicit CEO approval |
| 3. Render timeout | `remotion_runner` terminates process tree via Windows Job Object; job fails | Inspect stage timings; disable flag if Hybrid regresses | Explicit CEO approval |
| 4. Out-of-Memory (OOM) | Process exits non-zero; job fails cleanly; check RAM preflight | Free RAM / disable flag; never run concurrency > 1 | Explicit CEO approval |
| 5. A/V drift > 0.5s or QA fail | `validate_production_video_metadata` rejects MP4 before Storage upload | Job fails; no corrupt MP4 uploaded; rollback flag if systemic | Explicit CEO approval |
| 6. Invalid `speakerTimeline` | `validate_speaker_timeline` raises `PermanentJobError` (or adapter fails closed to `REST`) | Fix upstream timeline source; never guess speakers | Explicit CEO approval |
| 7. Invalid feature flag value | `WorkerConfig.from_env()` raises `ValueError` at startup | Fix `worker/.env` to `false` and restart Worker | Owner manual action |
| 8. Worker restart mid-render | Lease expires / stale recovery; fencing token blocks stale completion | Manual CEO review & re-enqueue (no duplicate active job allowed) | Explicit CEO approval |
| 9. Output fails visual review | Held at CEO Checkpoint 2 (`waiting_final_approval`) — never auto-published | CEO rejects, disables flag if needed, re-renders with `Distriklol` (`legacy_v1`) | Explicit CEO approval |
| 10. Hybrid visual regression | Detected in staging/checkpoint | Flip `WORKER_DISTRIKLOL_HYBRID25D_ENABLED=false` + Worker restart (instant rollback to `legacy_v1`) | Explicit CEO approval |

```mermaid
flowchart TD
  FAIL["Render Job Fails or Fails CEO Checkpoint 2"] --> NOAUTO["NO Automatic Retry / NO Silent Fallback"]
  NOAUTO --> STATE["Job Terminal Failed (1/1) or Revision Requested (Lease & Fencing Intact)"]
  STATE --> CEO{"CEO Decision"}
  CEO -->|"Fix Hybrid Issue"| FIX["Patch + Offline Validation"]
  CEO -->|"Rollback to legacy_v1"| OFF["Set WORKER_DISTRIKLOL_HYBRID25D_ENABLED=false in worker/.env"]
  OFF --> RESTART["Controlled Local Worker Restart"]
  RESTART --> REENQ["CEO Manually Enqueues New Render Job via Web Studio"]
  REENQ --> LEG["Ekko Renders with Distriklol (legacy_v1)"]
```

---

## 11. Resource & Performance Capacity Planning

### 11.1 Measured Offline Baseline (`[FINDING]` — Increment 3.6J)
- Hardware: Intel Core i5-13450HX, 11.71 GB usable RAM (`11,995.9 MB`), NVIDIA RTX 3050 6GB (`0 MiB` used during validation — rendering ran via CPU/ANGLE/SwiftShader path; **GPU acceleration is NOT proven**).
- Stage 2 (`90 frames` / `3.0s`, `1080×1920 @ 30fps`, concurrency `1`): `23.8s` (`~3.78 fps`), `1.1 MB`, RAM `4.52 → 4.42 GB` free.
- Stage 3 (`270 frames` / `9.0s`, `1080×1920 @ 30fps`, concurrency `1`): `45.0s` (`~6.00 fps` after warm bundle/texture cache), `3.1 MB`, RAM `4.45 → 4.48 GB` free.

### 11.2 Extrapolated Capacity Estimates (`[ASSUMPTION]` — Estimates Only, NOT Actual Benchmarks)

| Target Episode Duration | Frames @ 30 FPS | Estimated Render Time @ ~6 FPS (Warm) | Estimated Render Time @ ~3.5–4.5 FPS (Conservative / Heavy Scenes) | Current Timeout (`1200s`) Margin |
|---|---|---|---|---|
| `30s` | `900` | `~150s` (`2.5 min`) | `~200–260s` (`3.3–4.3 min`) | Safe (`~5×` headroom) |
| `45s` | `1,350` | `~225s` (`3.8 min`) | `~300–390s` (`5.0–6.5 min`) | Safe (`~3×` headroom) |
| `60s` | `1,800` | `~300s` (`5.0 min`) | `~400–515s` (`6.7–8.6 min`) | Safe (`~2.3×` headroom) |
| `67s` (EP #9002 scale) | `2,010` | `~335s` (`5.6 min`) | `~450–575s` (`7.5–9.6 min`) | Safe (`~2×` headroom) |

### 11.3 Resource Safety Rules (`[PROPOSED]`)
- **Render Concurrency:** Strictly **`1`** (`WORKER_RENDER_CONCURRENCY=1`) — singleton heavy compute lease (`heavy_compute` mutex + DB lease). Never run concurrent Remotion renders on 11.71 GB RAM.
- **Pre-Render RAM Gate:** Require **≥ 2,048 MB** (ideal **≥ 2,560 MB**) available physical RAM before starting heavy renders; if below threshold, **STOP** (do not start render).
- **Texture Cache Bound:** Keep `SvgTextureCache` bounded (`DEFAULT_SVG_TEXTURE_CACHE_MAX_ENTRIES`) and disposed on unmount to prevent Chromium memory growth across 1,800+ frames.

---

## 12. Security & Production Safety (`[VERIFIED]` + `[PROPOSED]`)

- **`[VERIFIED]`** CEO Gate (`HttpOnly`, `Secure`, `SameSite=Lax`), private Storage canonical `storage://` URIs, symlink/path-traversal containment in `AssetResolver` & `remotion_runner.py`, `shell=False` subprocess execution, and server-authoritative `maxAttempts=1` for `render` jobs remain 100% intact.
- **`[PROPOSED]`** Feature flag lives only in server/local `worker/.env` (never exposed to browser client bundle or public API).

---

## 13. Implementation Roadmap (`[PROPOSED]` — Do NOT Execute Until Approved)

| Increment | Phase | Objective & Scope | Candidate Files | Dependencies | Acceptance Criteria | Regression & Resource Req | Approval Gate |
|---|---|---|---|---|---|---|---|
| **3.6M-A** | **A. Prerequisites (Optional / Parallel)** | Decide & design Production `speakerTimeline` source (Option A: Tifa dialogue tags + Marika multi-turn synthesis vs interim `REST`-only rollout). | `docs/BLUEPRINT.md`, (future: `web/src/lib/ai/contracts/`, `worker/src/marika/`) | Owner decision on Open Question #1 | Approved spec for `speakerTimeline` source or explicit sign-off for interim `REST` rollout | Docs/design review only | Owner sign-off |
| **3.6M-B** | **B. Feature Flag** | Add `WORKER_DISTRIKLOL_HYBRID25D_ENABLED` (default `false`, fail-closed `_parse_bool`) to `WorkerConfig` & `resolve_composition_id_for_channel()`. | `worker/src/config.py`, `worker/src/ekko/contracts.py`, `worker/tests/test_ekko_contracts.py`, `worker/tests/test_config.py` | 3.6L approval | Default `false` → `"Distriklol"`; `true` → `"DistriklolHybrid25D"` (Distriklol only); invalid env raises `ValueError`; LunaVault unaffected | Worker unit tests; no render | Owner code review |
| **3.6M-C** | **C. Production Composition Registration** | Register `<Composition id="DistriklolHybrid25D" component={Hybrid25DComposition} ... />` in `video/src/Root.tsx` alongside existing `"Distriklol"`. | `video/src/Root.tsx`, `video/tests/` | 3.6M-B | `remotion compositions` lists both `Distriklol` & `DistriklolHybrid25D`; `Distriklol` & `LunaVaultComposition` unchanged | Video typecheck + `101+` tests | Owner code review |
| **3.6M-D** | **D. Worker Integration** | Wire `config.distriklol_hybrid25d_enabled` in `worker/src/ekko/handler.py#L143` (and forward optional verified `speakerTimeline` if present). | `worker/src/ekko/handler.py`, `worker/src/ekko/render_prep.py`, `worker/tests/test_ekko_handler.py` | 3.6M-B, 3.6M-C | Pinned `composition_id` logged & returned in atomic completion; zero governance changes | Worker Ekko tests; no Production job | Owner code review |
| **3.6M-E** | **E. Speaker Timeline Integration** | *(Separate Audio Milestone)* Emit verified `speakerSegments[]` from Marika multi-turn synthesis & hydrate into Ekko `RenderProps.speakerTimeline`. | `worker/src/marika/*`, `worker/src/ekko/contracts.py`, `worker/src/ekko/render_prep.py` | 3.6M-A | Verified turns animate exact speaker; narrator/unknown stay `REST` | Marika + Ekko + Video tests | Owner sign-off |
| **3.6M-F** | **F. Offline E2E Validation** | Run real `prepare_render_workspace()` + `render_remotion_video(..., composition_id="DistriklolHybrid25D")` offline with synthetic fixture (NOT EP #9002). | Scratch only | 3.6M-C, 3.6M-D | MP4 passes `validate_production_video_metadata` (`h264`, `yuv420p`, `bt709`, `1080×1920`, `30fps`, `aac`) | Free RAM ≥ 2.5 GB, concurrency 1 | Owner visual review |
| **3.6M-G** | **G. Controlled Staging / First Test Episode** | Enable `WORKER_DISTRIKLOL_HYBRID25D_ENABLED=true` locally, restart Worker, run **1 fresh test episode** (NOT EP #9002) through CEO Web Studio with manual Checkpoint 2 inspection. | `worker/.env` (untracked) | 3.6M-F | Full pipeline completes atomically; CEO inspects MP4 quality & stage timings | Free RAM ≥ 2.5 GB, concurrency 1 | Explicit CEO execution approval |
| **3.6M-H** | **H. Controlled Production Rollout & Monitoring** | Keep flag-gated until ≥ 3 consecutive Distriklol episodes pass CEO Checkpoint 2 cleanly; monitor render times, RAM headroom, and FFprobe QA. | `docs/PRD.md`, `docs/BLUEPRINT.md` | 3.6M-G | 0 OOM/timeout/regression across 3 episodes; rollback verified | Concurrency 1, RAM monitoring | Owner rollout approval |

---

## 14. Acceptance Criteria (for Production Integration Readiness)

Production integration may ONLY proceed to Controlled Rollout (3.6M-G) when ALL of the following are verified:
1. `WORKER_DISTRIKLOL_HYBRID25D_ENABLED` defaults to `false` and fails closed on invalid values.
2. `Distriklol` (`legacy_v1`) and `LunaVaultComposition` pass 100% regression tests unchanged.
3. `DistriklolHybrid25D` passes `validate_production_video_metadata` (`h264`, `yuv420p`, `bt709`, `1080×1920`, `30fps`, `aac`, A/V sync ≤ `0.5s`) via real `render_remotion_video()`.
4. Rollback (`WORKER_DISTRIKLOL_HYBRID25D_ENABLED=false` + Worker restart) restores `Distriklol` cleanly without DB or code changes.
5. Owner has explicitly approved either (a) interim `REST`-only rollout prior to Marika multi-speaker upgrade, or (b) completion of Increment 3.6M-E (`speakerTimeline` source) first.

---

## 15. Open Questions for Owner (`[OPEN QUESTION]`)

1. **Lip-Sync Timing vs Rollout Order:** Should Production Hybrid 2.5D rollout wait for the Marika multi-speaker `speakerTimeline` milestone (3.6M-E) so characters have verified lip-sync from Episode 1, OR should we first land the feature flag + `Root.tsx` registration (3.6M-B → 3.6M-D) with `WORKER_DISTRIKLOL_HYBRID25D_ENABLED=false`?
2. **Pre-Render RAM Guard in Worker:** Should Ekko add an optional pre-render available-RAM check (e.g., failing cleanly with `RetryableJobError` or `PermanentJobError` if free RAM < 2,048 MB) before spawning Chromium?
3. **GPU Acceleration Investigation:** Since Increment 3.6J ran on CPU/ANGLE (`0 MiB` VRAM used on RTX 3050 6GB) at `~6 FPS`, does Owner want to keep CPU/ANGLE (already `~5.6 min` estimated for 67s — well inside `1200s` timeout) or evaluate hardware WebGL acceleration in a separate future performance task?

---

## 16. Final Recommendation

- **Verdict:** **`BLOCKED BY PREREQUISITES`** *(for immediate Production rollout)* / **`READY FOR INCREMENT 3.6M-B IMPLEMENTATION`** *(once Owner approves the feature-flag & `speakerTimeline` sequencing in Open Question #1)*.
- **Recommended Next Step:** Approve **Increment 3.6M-B** (Worker feature flag `WORKER_DISTRIKLOL_HYBRID25D_ENABLED=false` default) + **3.6M-C** (`Root.tsx` registration of `DistriklolHybrid25D`), while keeping Production default on `Distriklol` (`legacy_v1`) until the `speakerTimeline` source (3.6M-E) or Owner's interim rollout decision is finalized.
