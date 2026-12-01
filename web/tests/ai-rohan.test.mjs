/**
 * Phase 1D.3.4 — Offline Unit Tests for Rohan (Visual Director)
 *
 * Covers:
 * - Distriklol (Hybrid 2.5D) & LunaVault (Documentary Collage) storyboard generation & persistence
 * - Strict payload validation, channel ownership check, & prerequisite script check
 * - Disallowed episode statuses (including `storyboarding`, `draft`, `approved`)
 * - Conditional agent_states claim (step 4A) & episode claim (step 4B)
 * - Concurrent request rejection (409 without invoking AI)
 * - AI provider failure, contract validation failure (invalid timeRange / unknown character)
 * - Storyboard persistence failure (`{ error }` & 0-row conditional save)
 * - Exception-safe cleanup, rollback failure (`cleanupWarning`), & agent cleanup failure
 * - Post-persist agent `done` sync failure (`partialPersist`) & snapshot failure (`snapshotUnavailable`)
 * - Route-level CEO auth (401), rate limit (429), validation (400), & `partialPersist`/`cleanupWarning` forwarding
 *
 * 100% offline: uses in-memory mock Supabase client & mock AI router.
 * Zero real API keys, zero internet requests, zero remote DB mutations.
 * Note: In-memory mock tests verify application query structure and control flow;
 * they do NOT prove PostgreSQL MVCC locking or multi-connection concurrency.
 *
 * Run from `web/`:
 *   node tests/ai-rohan.test.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_ROOT = path.resolve(__dirname, "..");
const SRC_ROOT = path.join(WEB_ROOT, "src");

const require = createRequire(import.meta.url);
const ts = require(path.join(WEB_ROOT, "node_modules", "typescript"));

const moduleCache = new Map();

function loadTsModule(filePath, overrides = {}) {
  const abs = path.resolve(filePath);
  const cacheKey = `${abs}::${Object.keys(overrides).sort().join(",")}`;
  if (moduleCache.has(cacheKey)) return moduleCache.get(cacheKey).exports;

  const source = fs.readFileSync(abs, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: abs,
  });

  const mod = { exports: {} };
  moduleCache.set(cacheKey, mod);

  const localRequire = (specifier) => {
    if (specifier in overrides) return overrides[specifier];
    if (specifier === "server-only") return {};
    if (specifier.startsWith("@/")) {
      const base = path.join(SRC_ROOT, specifier.slice(2));
      const target = fs.existsSync(`${base}.ts`)
        ? `${base}.ts`
        : path.join(base, "index.ts");
      return loadTsModule(target, overrides);
    }
    return require(specifier);
  };

  const fn = new Function("require", "module", "exports", outputText);
  fn(localRequire, mod, mod.exports);
  return mod.exports;
}

const {
  extractAvailableAssetsFromManifest,
  parseRohanRequestPayload,
  runRohanVisualDirector,
} = loadTsModule(path.join(SRC_ROOT, "lib/ai/agents/rohan.ts"));

const CHANNEL_DISTRIKLOL_ID = "11111111-1111-4111-8111-111111111111";
const CHANNEL_LUNAVAULT_ID = "11111111-1111-4111-8111-222222222222";
const EPISODE_ID = "22222222-2222-4222-8222-222222222222";
const EPISODE_LUNA_ID = "22222222-2222-4222-8222-333333333333";

const FAKE_SNAPSHOT = {
  ok: true,
  mode: "live",
  updatedAt: "2026-11-28T00:00:00.000Z",
  fingerprint: "mock-fp-rohan",
  channels: [],
  employees: {},
};

const FAKE_AI_META = {
  providerUsed: "gemini",
  modelUsed: "gemini-2.5-flash",
  attempts: [
    {
      provider: "gemini",
      model: "gemini-2.5-flash",
      ok: true,
      statusCode: 200,
      latencyMs: 18,
    },
  ],
  fallbackUsed: false,
  latencyMs: 18,
};

function matchesFilters(row, filters) {
  return filters.every(([opType, col, val]) => {
    if (opType === "in") {
      return Array.isArray(val) && val.includes(row[col]);
    }
    return row[col] === val;
  });
}

function createMockSupabase(initial = {}) {
  const defaultAgentStates = {
    rohan: {
      agent_id: "rohan",
      state: "idle",
      bubble_text: "Standby storyboard visual.",
      current_episode_id: null,
    },
  };

  const mergedAgentStates = { ...defaultAgentStates };
  if (initial.agent_states) {
    for (const [key, val] of Object.entries(initial.agent_states)) {
      mergedAgentStates[key] = {
        ...(defaultAgentStates[key] ?? {}),
        agent_id: key,
        ...val,
      };
    }
  }

  const db = {
    channels: initial.channels ?? [
      {
        id: CHANNEL_DISTRIKLOL_ID,
        slug: "distriklol",
        name: "Distriklol",
        style_type: "hybrid_25d",
        tone_prompt: "Komedi absurd Bahasa Indonesia santai (gue/lo).",
        voice_id: "id-ID-ArdiNeural",
        character_manifest_json: {
          style: "Hybrid 2.5D (3D low-poly world + 2D expressive cartoon cutouts)",
          characters: [
            { id: "kiko", name: "Kiko", role: "Tokoh Utama" },
            { id: "bara", name: "Bara", role: "Sahabat" },
            { id: "pak_kumis", name: "Pak Kumis", role: "NPC Warga" },
          ],
        },
      },
      {
        id: CHANNEL_LUNAVAULT_ID,
        slug: "lunavault",
        name: "LunaVault",
        style_type: "documentary_collage",
        tone_prompt: "Storytelling misteri & konspirasi gelap Bahasa Indonesia.",
        voice_id: "id-ID-ArdiNeural",
        character_manifest_json: {
          style: "Documentary Collage / Dark Motion Graphics",
          characters: [
            { id: "sang_arsiparis", name: "Sang Arsiparis", role: "Narator Tunggal" },
          ],
          locations: ["Papan Arsip Gelap", "Meja Investigasi Benang Merah"],
        },
      },
    ],
    episodes: initial.episodes ?? [
      {
        id: EPISODE_ID,
        channel_id: CHANNEL_DISTRIKLOL_ID,
        episode_number: 1,
        status: "scripting",
        selected_script:
          "Di distrik ini, Kiko cuma mau beli es teh di warung Pak Kumis, tapi malah salah masuk ruang rapat RT!",
        storyboard_json: [],
      },
      {
        id: EPISODE_LUNA_ID,
        channel_id: CHANNEL_LUNAVAULT_ID,
        episode_number: 1,
        status: "scripting",
        selected_script:
          "Berkas nomor 001 dibuka. Peta tua di arsip bawah tanah menunjukkan koordinat pulau yang menghilang sejak 1974.",
        storyboard_json: [],
      },
    ],
    agent_states: mergedAgentStates,
    agentHistory: [],
    failOn: initial.failOn ?? {},
  };

  const client = {
    from(table) {
      let op = "select";
      let filters = [];
      let updatePayload = null;

      const exec = async () => {
        if (table === "channels" && op === "select") {
          const rows = db.channels.filter((r) => matchesFilters(r, filters));
          return { data: rows, error: null };
        }

        if (table === "episodes") {
          if (op === "select") {
            const rows = db.episodes.filter((r) => matchesFilters(r, filters));
            return { data: rows, error: null };
          }
          if (op === "update") {
            const isStoryboardSave = Boolean(updatePayload?.storyboard_json);
            const isClaim =
              !isStoryboardSave && updatePayload?.status === "storyboarding";
            const isRollback =
              !isStoryboardSave &&
              !isClaim &&
              filters.some(
                ([t, col, val]) =>
                  t === "eq" && col === "status" && val === "storyboarding"
              );

            if (isClaim && db.failOn.episodeClaimLost) {
              return { data: [], error: null };
            }
            if (isClaim && db.failOn.episodeClaimError) {
              return { data: null, error: db.failOn.episodeClaimError };
            }
            if (isStoryboardSave && db.failOn.throwOnStoryboardSave) {
              throw new Error("Simulated socket drop on storyboard save");
            }
            if (isStoryboardSave && db.failOn.storyboardSaveError) {
              return { data: null, error: db.failOn.storyboardSaveError };
            }
            if (isStoryboardSave && db.failOn.storyboardSaveZeroRows) {
              return { data: [], error: null };
            }
            if (isRollback && db.failOn.episodeRollbackError) {
              return { data: null, error: db.failOn.episodeRollbackError };
            }

            const updated = [];
            for (const row of db.episodes) {
              if (matchesFilters(row, filters)) {
                Object.assign(row, updatePayload);
                updated.push({ ...row });
              }
            }
            return { data: updated, error: null };
          }
        }

        if (table === "agent_states" && op === "update") {
          const isClaimOp = filters.some(
            ([t, col]) => t === "in" && col === "state"
          );
          if (isClaimOp && db.failOn.agentClaimError) {
            return { data: null, error: db.failOn.agentClaimError };
          }
          if (updatePayload?.state === "done" && db.failOn.agentDoneError) {
            return { data: null, error: db.failOn.agentDoneError };
          }
          if (
            (updatePayload?.state === "error" ||
              updatePayload?.state === "idle") &&
            db.failOn.agentCleanupError
          ) {
            return { data: null, error: db.failOn.agentCleanupError };
          }

          const updated = [];
          for (const [agentKey, row] of Object.entries(db.agent_states)) {
            if (matchesFilters(row, filters)) {
              Object.assign(row, updatePayload);
              db.agentHistory.push({ agentId: agentKey, ...updatePayload });
              updated.push({ ...row });
            }
          }
          return { data: updated, error: null };
        }

        return { data: [], error: null };
      };

      const builder = {
        select() {
          return builder;
        },
        update(patch) {
          op = "update";
          updatePayload = patch;
          return builder;
        },
        eq(col, val) {
          filters.push(["eq", col, val]);
          return builder;
        },
        in(col, values) {
          filters.push(["in", col, values]);
          return builder;
        },
        maybeSingle: async () => {
          const res = await exec();
          if (res.error) return res;
          return { data: res.data?.[0] ?? null, error: null };
        },
        then(resolve, reject) {
          return exec().then(resolve, reject);
        },
      };

      return builder;
    },
  };

  return { client, db };
}

function makeValidDistriklolStoryboard() {
  return {
    scenes: [
      {
        timeRange: "00:00-00:02",
        durationSec: 2,
        location: "Warung Pojok 3D Low-Poly",
        character: "Kiko",
        expressionOrPose: "senyum_pede memegang gelas kosong",
        camera: "Medium Shot",
        highlightText: "MAU BELI ES",
      },
      {
        timeRange: "00:02-00:05",
        durationSec: 3,
        location: "Ruang Rapat RT 3D Low-Poly",
        character: "Pak Kumis",
        expressionOrPose: "menunjuk papan tulis serius",
        camera: "Whip Pan Close-Up",
        highlightText: "SALAH RUANGAN",
      },
      {
        timeRange: "00:05-00:07",
        durationSec: 2,
        location: "Ruang Rapat RT 3D Low-Poly",
        character: "Bara",
        expressionOrPose: "wajah datar sambil mengacungkan jempol",
        camera: "Quick Zoom-In",
        highlightText: "KIKO APES LAGI",
      },
    ],
  };
}

function makeValidLunaVaultStoryboard() {
  return {
    scenes: [
      {
        timeRange: "00:00-00:02",
        durationSec: 2,
        location: "Papan Arsip Gelap dengan Benang Merah",
        character: "Sang Arsiparis",
        expressionOrPose: "memegang_map_arsip bertuliskan RAHASIA",
        camera: "Slow Zoom-In",
        highlightText: "BERKAS 001",
      },
      {
        timeRange: "00:02-00:04",
        durationSec: 2,
        location: "Meja Investigasi Peta Tua 1974",
        character: "Sang Arsiparis",
        expressionOrPose: "menunjuk_papan_bukti dengan koordinat merah",
        camera: "Top-Down Pan",
        highlightText: "PULAU HILANG",
      },
      {
        timeRange: "00:04-00:07",
        durationSec: 3,
        location: "Kliping Koran Arsip & Stempel REDACTED",
        character: "Sang Arsiparis",
        expressionOrPose: "membenarkan_kacamata di siluet gelap",
        camera: "Close-Up",
        highlightText: "TERHAPUS 1974",
      },
    ],
  };
}

const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS: ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`FAIL: ${name}\n`, err);
    process.exitCode = 1;
  }
}

async function run() {
  // 1. Rohan succeeds for Distriklol (Hybrid 2.5D) & persists storyboard + waiting_script_approval
  await test("1. Rohan berhasil menyusun & menyimpan storyboard Distriklol (Hybrid 2.5D) ke waiting_script_approval", async () => {
    const { client, db } = createMockSupabase();
    const res = await runRohanVisualDirector(
      { episodeId: EPISODE_ID, channelSlug: "distriklol" },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ userPrompt, validate }) => {
          assert.match(userPrompt, /Kiko, Bara, Pak Kumis/);
          const v = validate(makeValidDistriklolStoryboard());
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.sceneCount, 3);
    assert.equal(res.totalDurationSec, 7);
    assert.equal(res.snapshotUnavailable, false);
    assert.deepEqual(res.snapshot, FAKE_SNAPSHOT);
    assert.equal(db.episodes[0].status, "waiting_script_approval");
    assert.equal(db.episodes[0].storyboard_json.length, 3);
    assert.equal(db.episodes[0].storyboard_json[0].character, "Kiko");
    assert.equal(db.agentHistory[0].state, "working");
    assert.equal(db.agent_states.rohan.state, "done");
  });

  // 2. Rohan succeeds for LunaVault (Documentary Collage + Sang Arsiparis)
  await test("2. Rohan berhasil menyusun & menyimpan storyboard LunaVault (Documentary Collage)", async () => {
    const { client, db } = createMockSupabase();
    const res = await runRohanVisualDirector(
      { episodeId: EPISODE_LUNA_ID, channelSlug: "lunavault" },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ userPrompt, validate }) => {
          assert.match(userPrompt, /Sang Arsiparis/);
          assert.match(userPrompt, /Papan Arsip Gelap/);
          const v = validate(makeValidLunaVaultStoryboard());
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.channelSlug, "lunavault");
    assert.equal(db.episodes[1].status, "waiting_script_approval");
    assert.equal(db.episodes[1].storyboard_json.length, 3);
    assert.equal(db.episodes[1].storyboard_json[0].character, "Sang Arsiparis");
    assert.equal(db.agent_states.rohan.state, "done");
  });

  // 3. Payload validation & manifest asset extraction
  await test("3. Validasi payload Rohan & ekstraksi karakter dari manifest JSON", async () => {
    assert.equal(parseRohanRequestPayload(null).valid, false);
    assert.equal(parseRohanRequestPayload({ episodeId: "not-a-uuid" }).valid, false);
    assert.equal(
      parseRohanRequestPayload({ episodeId: EPISODE_ID, channelSlug: "evil" }).valid,
      false
    );
    assert.equal(
      parseRohanRequestPayload({
        episodeId: EPISODE_ID,
        propsOrLocations: [""],
      }).valid,
      false
    );
    assert.equal(
      parseRohanRequestPayload({
        episodeId: EPISODE_ID,
        channelSlug: "distriklol",
        propsOrLocations: ["Warung Pojok"],
      }).valid,
      true
    );

    const extracted = extractAvailableAssetsFromManifest(
      { characters: ["Kiko", "kiko", { name: "Bara" }], locations: ["Pasar"] },
      ["Pasar", "Pos Ronda"]
    );
    assert.deepEqual(extracted.characters, ["Kiko", "Bara"]);
    assert.deepEqual(extracted.propsOrLocations, ["Pasar", "Pos Ronda"]);
  });

  // 4. Episode not found or channel mismatch -> 404
  await test("4. Rohan menolak episode tidak ditemukan atau bukan milik channel terkait (404)", async () => {
    const { client } = createMockSupabase();
    const notFound = await runRohanVisualDirector(
      { episodeId: "99999999-9999-4999-8999-999999999999" },
      { supabase: client }
    );
    assert.equal(notFound.ok, false);
    assert.equal(notFound.status, 404);

    // EPISODE_ID belongs to distriklol, but caller specifies lunavault -> 404
    const wrongChannel = await runRohanVisualDirector(
      { episodeId: EPISODE_ID, channelSlug: "lunavault" },
      { supabase: client }
    );
    assert.equal(wrongChannel.ok, false);
    assert.equal(wrongChannel.status, 404);
  });

  // 5. Disallowed episode status & missing selected_script -> 409
  await test("5. Rohan menolak status episode tidak memenuhi syarat (storyboarding/draft/approved) & naskah kosong (409)", async () => {
    for (const badStatus of ["draft", "storyboarding", "waiting_script_approval", "approved"]) {
      const { client } = createMockSupabase({
        episodes: [
          {
            id: EPISODE_ID,
            channel_id: CHANNEL_DISTRIKLOL_ID,
            episode_number: 1,
            status: badStatus,
            selected_script: "Ada naskah.",
            storyboard_json: [],
          },
        ],
      });
      let aiCalled = false;
      const res = await runRohanVisualDirector(
        { episodeId: EPISODE_ID },
        {
          supabase: client,
          generateJson: async () => {
            aiCalled = true;
            return { ok: true, data: makeValidDistriklolStoryboard(), metadata: FAKE_AI_META };
          },
        }
      );
      assert.equal(res.ok, false);
      assert.equal(res.status, 409);
      assert.equal(aiCalled, false);
    }

    // Missing selected_script
    const { client: noScriptClient } = createMockSupabase({
      episodes: [
        {
          id: EPISODE_ID,
          channel_id: CHANNEL_DISTRIKLOL_ID,
          episode_number: 1,
          status: "scripting",
          selected_script: "   ",
          storyboard_json: [],
        },
      ],
    });
    const noScriptRes = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      { supabase: noScriptClient }
    );
    assert.equal(noScriptRes.ok, false);
    assert.equal(noScriptRes.status, 409);
  });

  // 6. Agent claim failure (error & already working) & Episode claim loss (step 4B)
  await test("6. Rohan menangani gagal agent claim (500/409) & gagal episode claim step 4B (lepas agent ke idle, 409)", async () => {
    // 6A: agentClaimError -> 500, no AI call
    const { client: cErr } = createMockSupabase({
      failOn: { agentClaimError: { code: "XX000", message: "agent db error" } },
    });
    let aiCalled = false;
    const resErr = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: cErr,
        generateJson: async () => {
          aiCalled = true;
          return { ok: true, data: makeValidDistriklolStoryboard(), metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(resErr.ok, false);
    assert.equal(resErr.status, 500);
    assert.equal(aiCalled, false);

    // 6B: Rohan already working -> 409, no AI call
    const { client: cBusy } = createMockSupabase({
      agent_states: { rohan: { state: "working", bubble_text: "Sibuk..." } },
    });
    const resBusy = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: cBusy,
        generateJson: async () => {
          aiCalled = true;
          return { ok: true, data: makeValidDistriklolStoryboard(), metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(resBusy.ok, false);
    assert.equal(resBusy.status, 409);
    assert.equal(aiCalled, false);

    // 6C: Agent claim wins, episode claim loses (step 4B) -> agent released to idle, 409, no AI call
    const { client: cEpLost, db: dbEpLost } = createMockSupabase({
      failOn: { episodeClaimLost: true },
    });
    const resEpLost = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: cEpLost,
        generateJson: async () => {
          aiCalled = true;
          return { ok: true, data: makeValidDistriklolStoryboard(), metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(resEpLost.ok, false);
    assert.equal(resEpLost.status, 409);
    assert.equal(aiCalled, false);
    assert.equal(dbEpLost.agentHistory[0].state, "working");
    assert.equal(dbEpLost.agent_states.rohan.state, "idle");
  });

  // 7. AI provider failure & storyboard validation failure (character not in manifest / bad timeRange)
  await test("7. Rohan menangani kegagalan AI provider & output storyboard tidak valid (karakter ilegal / timeRange salah)", async () => {
    const { client: cFail, db: dbFail } = createMockSupabase();
    const resFail = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: cFail,
        generateJson: async () => ({
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: "Provider AI tidak tersedia.",
          metadata: { ...FAKE_AI_META, providerUsed: null },
        }),
      }
    );
    assert.equal(resFail.ok, false);
    assert.equal(resFail.status, 502);
    assert.equal(dbFail.episodes[0].status, "scripting"); // restored!
    assert.equal(dbFail.agent_states.rohan.state, "error");

    // Unknown character rejected by validateRohanOutput with allowedCharacters
    const { client: cBadChar, db: dbBadChar } = createMockSupabase();
    const resBadChar = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: cBadChar,
        generateJson: async ({ validate }) => {
          const invalid = makeValidDistriklolStoryboard();
          invalid.scenes[1].character = "Karakter Asing Tidak Terdaftar";
          const v = validate(invalid);
          assert.equal(v.valid, false);
          return {
            ok: false,
            code: "ALL_PROVIDERS_FAILED",
            error: v.reason,
            metadata: { ...FAKE_AI_META, providerUsed: null },
          };
        },
      }
    );
    assert.equal(resBadChar.ok, false);
    assert.equal(resBadChar.status, 502);
    assert.equal(dbBadChar.episodes[0].status, "scripting");
    assert.equal(dbBadChar.agent_states.rohan.state, "error");
  });

  // 8. Storyboard persistence failure ({ error }, 0-row save, & thrown exception)
  await test("8. Rohan menangani kegagalan penyimpanan storyboard ({ error }, 0 rows, & thrown exception)", async () => {
    // 8A: { error }
    const { client: c1, db: db1 } = createMockSupabase({
      failOn: { storyboardSaveError: { code: "XX000", message: "disk full" } },
    });
    const r1 = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: c1,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolStoryboard()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(r1.ok, false);
    assert.equal(r1.status, 500);
    assert.equal(db1.episodes[0].status, "scripting");
    assert.equal(db1.agent_states.rohan.state, "error");

    // 8B: 0-row conditional save -> 409
    const { client: c2, db: db2 } = createMockSupabase({
      failOn: { storyboardSaveZeroRows: true },
    });
    const r2 = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: c2,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolStoryboard()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(r2.ok, false);
    assert.equal(r2.status, 409);
    assert.equal(db2.agent_states.rohan.state, "error");

    // 8C: thrown exception -> guarded rollback + agent error
    const { client: c3, db: db3 } = createMockSupabase({
      failOn: { throwOnStoryboardSave: true },
    });
    const r3 = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: c3,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolStoryboard()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(r3.ok, false);
    assert.equal(r3.status, 500);
    assert.equal(db3.episodes[0].status, "scripting");
    assert.equal(db3.agent_states.rohan.state, "error");
  });

  // 9. Rollback failure & agent cleanup failure -> cleanupWarning reported
  await test("9. Rohan mendeteksi kegagalan rollback & kegagalan cleanup agent via cleanupWarning", async () => {
    const { client: cRb, db: dbRb } = createMockSupabase({
      failOn: {
        storyboardSaveError: { code: "XX000", message: "save failed" },
        episodeRollbackError: { code: "XX000", message: "rollback failed" },
      },
    });
    const rRb = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: cRb,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolStoryboard()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(rRb.ok, false);
    assert.equal(rRb.status, 500);
    assert.ok(typeof rRb.cleanupWarning === "string" && rRb.cleanupWarning.length > 0);
    assert.equal(dbRb.agent_states.rohan.state, "error"); // still attempted!

    // Agent cleanup fails on episode claim loss
    const { client: cAg } = createMockSupabase({
      failOn: {
        episodeClaimLost: true,
        agentCleanupError: { code: "XX000", message: "agent release failed" },
      },
    });
    const rAg = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      { supabase: cAg }
    );
    assert.equal(rAg.ok, false);
    assert.equal(rAg.status, 409);
    assert.ok(typeof rAg.cleanupWarning === "string" && rAg.cleanupWarning.length > 0);
  });

  // 10. Post-persist agent `done` sync failure -> partialPersist (storyboard preserved, no false 200)
  await test("10. Rohan: sinkronisasi agent done gagal pasca-simpan -> storyboard tetap tersimpan & respons partialPersist (500)", async () => {
    const { client, db } = createMockSupabase({
      failOn: { agentDoneError: { code: "XX000", message: "agent_states down" } },
    });
    const res = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolStoryboard()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.deepEqual(res.partialPersist, {
      storyboardSaved: true,
      sceneCount: 3,
      agentStateSynced: false,
    });
    assert.equal(db.episodes[0].status, "waiting_script_approval");
    assert.equal(db.episodes[0].storyboard_json.length, 3);
  });

  // 11. Snapshot failure after commit -> storyboard preserved & ok: true with snapshotUnavailable: true
  await test("11. Rohan: snapshot gagal setelah persistensi -> storyboard tetap berhasil (ok: true, snapshotUnavailable: true)", async () => {
    const { client, db } = createMockSupabase();
    const res = await runRohanVisualDirector(
      { episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => {
          throw new Error("Snapshot read timeout");
        },
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolStoryboard()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(res.ok, true);
    assert.equal(res.snapshot, null);
    assert.equal(res.snapshotUnavailable, true);
    assert.equal(db.episodes[0].status, "waiting_script_approval");
    assert.equal(db.episodes[0].storyboard_json.length, 3);
    assert.equal(db.agent_states.rohan.state, "done");
  });

  // 12. Concurrent requests for the same episode -> only 1 succeeds, 2nd gets 409 without calling AI
  await test("12. Rohan concurrency (mock): 2 request paralel untuk episode sama -> hanya 1 sukses, lainnya 409 tanpa panggil AI", async () => {
    const { client, db } = createMockSupabase();
    let aiCallCount = 0;

    const [r1, r2] = await Promise.all([
      runRohanVisualDirector(
        { episodeId: EPISODE_ID },
        {
          supabase: client,
          fetchSnapshot: async () => FAKE_SNAPSHOT,
          generateJson: async ({ validate }) => {
            aiCallCount += 1;
            await new Promise((r) => setTimeout(r, 15));
            return {
              ok: true,
              data: validate(makeValidDistriklolStoryboard()).value,
              metadata: FAKE_AI_META,
            };
          },
        }
      ),
      runRohanVisualDirector(
        { episodeId: EPISODE_ID },
        {
          supabase: client,
          fetchSnapshot: async () => FAKE_SNAPSHOT,
          generateJson: async ({ validate }) => {
            aiCallCount += 1;
            await new Promise((r) => setTimeout(r, 15));
            return {
              ok: true,
              data: validate(makeValidDistriklolStoryboard()).value,
              metadata: FAKE_AI_META,
            };
          },
        }
      ),
    ]);

    const successes = [r1, r2].filter((r) => r.ok);
    const conflicts = [r1, r2].filter((r) => !r.ok && r.status === 409);

    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 1);
    assert.equal(aiCallCount, 1);
    assert.equal(db.episodes[0].status, "waiting_script_approval");
    assert.equal(db.episodes[0].storyboard_json.length, 3);
    assert.equal(db.agent_states.rohan.state, "done");
  });

  // 13. Route POST /api/ai/rohan: CEO auth (401), rate limit (429), validation (400), & partialPersist/cleanupWarning forwarding
  await test("13. Route POST /api/ai/rohan: auth CEO (401), rate limit (429), validasi (400), & teruskan partialPersist/cleanupWarning", async () => {
    let authAllowed = false;
    let rateAllowed = true;
    const nextMock = {
      NextResponse: {
        json(body, init = {}) {
          return {
            status: init.status ?? 200,
            headers: new Headers(init.headers ?? {}),
            json: async () => body,
          };
        },
      },
    };

    const rohanRoute = loadTsModule(
      path.join(SRC_ROOT, "app/api/ai/rohan/route.ts"),
      {
        "next/server": nextMock,
        "@/lib/auth": {
          SESSION_COOKIE_NAME: "curiohouse_session",
          verifySessionToken: async () => authAllowed,
        },
        "@/lib/ai/rate-limit": {
          deriveAiRateLimitKey: () => "ceo-ai:rohan-test",
          consumeAiRateLimit: () =>
            rateAllowed
              ? {
                  allowed: true,
                  limit: 10,
                  remaining: 9,
                  retryAfterSeconds: 0,
                  resetAt: 0,
                }
              : {
                  allowed: false,
                  limit: 10,
                  remaining: 0,
                  retryAfterSeconds: 30,
                  resetAt: 0,
                },
        },
        "@/lib/supabase/server": {
          getSupabaseEnvStatus: () => ({ hasUrl: true, hasServerSecretKey: true }),
        },
        "@/lib/ai/agents/rohan": {
          parseRohanRequestPayload,
          runRohanVisualDirector: async () => ({
            ok: false,
            status: 500,
            error:
              "Storyboard berhasil disimpan ke episode, tetapi gagal menyinkronkan status akhir Rohan.",
            partialPersist: {
              storyboardSaved: true,
              sceneCount: 3,
              agentStateSynced: false,
            },
            cleanupWarning: "Pelepasan lock status Rohan di database gagal.",
            aiMetadata: FAKE_AI_META,
          }),
        },
      }
    );

    const makeReq = (cookie, body) => ({
      cookies: {
        get: (n) =>
          n === "curiohouse_session" && cookie ? { value: cookie } : undefined,
      },
      json: async () => body,
    });

    // 401
    authAllowed = false;
    assert.equal((await rohanRoute.POST(makeReq(undefined, {}))).status, 401);

    // 429
    authAllowed = true;
    rateAllowed = false;
    const rl = await rohanRoute.POST(
      makeReq("valid-tok", { episodeId: EPISODE_ID })
    );
    assert.equal(rl.status, 429);
    assert.equal(rl.headers.get("retry-after"), "30");

    // 400
    rateAllowed = true;
    assert.equal(
      (await rohanRoute.POST(makeReq("valid-tok", { episodeId: "bad" })))
        .status,
      400
    );

    // 500 forwarding partialPersist & cleanupWarning
    const partialRes = await rohanRoute.POST(
      makeReq("valid-tok", { episodeId: EPISODE_ID })
    );
    assert.equal(partialRes.status, 500);
    const body = await partialRes.json();
    assert.equal(body.ok, false);
    assert.deepEqual(body.partialPersist, {
      storyboardSaved: true,
      sceneCount: 3,
      agentStateSynced: false,
    });
    assert.equal(
      body.cleanupWarning,
      "Pelepasan lock status Rohan di database gagal."
    );
  });

  // 14. Phase 3.9 Step 4C: Distriklol persists sanitized cameraPlan & preserves legacy scenes without cameraPlan
  await test("14. Rohan Distriklol: menyimpan cameraPlan hasil sanitasi ke storyboard_json & mempertahankan scene legacy", async () => {
    const { client, db } = createMockSupabase();
    let capturedSystemPrompt = "";

    const res = await runRohanVisualDirector(
      { episodeId: EPISODE_ID, channelSlug: "distriklol" },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ systemPrompt, validate }) => {
          capturedSystemPrompt = systemPrompt;
          const raw = makeValidDistriklolStoryboard();
          raw.scenes[0].cameraPlan = {
            preset: "snap_zoom_in",
            shotType: "reaction",
            easing: "snap_out",
            holdRatio: 0.7,
            extraJunk: "dropped",
            subBeats: [
              { atProgress: 0.5, preset: "reaction_shake", durationSec: 0.4 },
              { atProgress: 0.85, preset: "close_up" },
              { atProgress: 0.95, preset: "wide_shot" },
            ],
          };
          raw.scenes[1].cameraPlan = {
            preset: "invalid_enum",
            movementDurationSec: -5,
            holdRatio: Number.NaN,
          };
          // Scene 2 intentionally omits cameraPlan
          const v = validate(raw);
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.match(capturedSystemPrompt, /cameraPlan/);
    assert.equal(db.episodes[0].status, "waiting_script_approval");
    assert.deepEqual(db.episodes[0].storyboard_json[0].cameraPlan, {
      preset: "snap_zoom_in",
      shotType: "reaction",
      easing: "snap_out",
      holdRatio: 0.7,
      subBeats: [
        { atProgress: 0.5, preset: "reaction_shake", durationSec: 0.4 },
        { atProgress: 0.85, preset: "close_up" },
      ],
    });
    assert.equal("cameraPlan" in db.episodes[0].storyboard_json[1], false);
    assert.equal("cameraPlan" in db.episodes[0].storyboard_json[2], false);

    // Defense-in-depth: even if a mocked generateJson returned unsanitized cameraPlan bypassing validate,
    // persistence still sanitizes before writing to episodes.storyboard_json
    const { client: cBypass, db: dbBypass } = createMockSupabase();
    const resBypass = await runRohanVisualDirector(
      { episodeId: EPISODE_ID, channelSlug: "distriklol" },
      {
        supabase: cBypass,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async () => {
          const raw = makeValidDistriklolStoryboard();
          raw.scenes[0].cameraPlan = {
            preset: "medium_shot",
            holdRatio: 2.5,
            injectedKey: "must_never_persist",
            movementDurationSec: Number.NaN,
          };
          return { ok: true, data: raw, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(resBypass.ok, true);
    assert.deepEqual(dbBypass.episodes[0].storyboard_json[0].cameraPlan, {
      preset: "medium_shot",
      holdRatio: 1,
    });
  });

  // 15. Phase 3.9 Step 4C: LunaVault prompt & persistence isolation (never writes cameraPlan)
  await test("15. Rohan LunaVault: prompt tanpa cameraPlan & persistence membuang cameraPlan yang disuntikkan", async () => {
    const { client, db } = createMockSupabase();
    let capturedSystemPrompt = "";

    const res = await runRohanVisualDirector(
      { episodeId: EPISODE_LUNA_ID, channelSlug: "lunavault" },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ systemPrompt, validate }) => {
          capturedSystemPrompt = systemPrompt;
          const injected = makeValidLunaVaultStoryboard();
          injected.scenes[0].cameraPlan = {
            preset: "snap_zoom_in",
            easing: "snap_out",
            holdRatio: 0.7,
          };
          const v = validate(injected);
          assert.equal(v.valid, true);
          // Validator itself must already strip cameraPlan for lunavault
          assert.equal("cameraPlan" in v.value.scenes[0], false);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.ok(!capturedSystemPrompt.includes("cameraPlan"));
    assert.equal(db.episodes[1].status, "waiting_script_approval");
    for (const persistedScene of db.episodes[1].storyboard_json) {
      assert.equal("cameraPlan" in persistedScene, false);
    }
  });

  const passed = results.filter((r) => r.ok).length;
  console.log(`\nSUMMARY: ${passed}/${results.length} Rohan unit tests passed.`);
}

run();
