/**
 * Phase 1D.3.5 — Offline Unit Tests for Evelyn (Social Media Manager)
 *
 * Covers:
 * - Distriklol & LunaVault 4-platform metadata generation & serialization to `captions_json`
 * - Honest episode status transition (`script_approved` stays `script_approved` when `video_url` is null;
 *   `rendering` with `video_url` transitions to `waiting_final_approval` for Checkpoint 2 CEO approval)
 * - Strict payload validation, episode not found (404), channel mismatch (404)
 * - Missing final script (409) & disallowed episode statuses (409)
 * - Conditional agent_states claim (step 4A) & episode claim (step 4B)
 * - Concurrent request rejection (409 without invoking AI)
 * - AI provider failure & invalid output rejection (missing platform / seoTitle)
 * - `captions_json` persistence failure (`{ error }`, 0 rows, thrown exception)
 * - Rollback failure & agent cleanup failure (`cleanupWarning`)
 * - Post-persist agent `done` sync failure (`partialPersist`) & snapshot failure (`snapshotUnavailable`)
 * - Route-level CEO auth (401), rate limit (429), validation (400), & `partialPersist`/`cleanupWarning` forwarding
 *
 * 100% offline: uses in-memory mock Supabase client & mock AI router.
 * Zero real API keys, zero internet requests, zero remote DB mutations.
 * Note: In-memory mock tests verify application query structure and control flow;
 * they do NOT prove PostgreSQL MVCC locking or multi-connection concurrency.
 *
 * Run from `web/`:
 *   node tests/ai-evelyn.test.mjs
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

const { parseEvelynRequestPayload, runEvelynSocialManager } = loadTsModule(
  path.join(SRC_ROOT, "lib/ai/agents/evelyn.ts")
);

const CHANNEL_DISTRIKLOL_ID = "11111111-1111-4111-8111-111111111111";
const CHANNEL_LUNAVAULT_ID = "11111111-1111-4111-8111-222222222222";
const EPISODE_ID = "22222222-2222-4222-8222-222222222222";
const EPISODE_LUNA_ID = "22222222-2222-4222-8222-333333333333";

const FAKE_SNAPSHOT = {
  ok: true,
  mode: "live",
  updatedAt: "2026-11-28T00:00:00.000Z",
  fingerprint: "mock-fp-evelyn",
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
      latencyMs: 16,
    },
  ],
  fallbackUsed: false,
  latencyMs: 16,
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
    evelyn: {
      agent_id: "evelyn",
      state: "idle",
      bubble_text: "Standby publikasi sosmed.",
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
        character_manifest_json: { characters: ["Kiko", "Bara", "Pak Kumis"] },
      },
      {
        id: CHANNEL_LUNAVAULT_ID,
        slug: "lunavault",
        name: "LunaVault",
        style_type: "documentary_collage",
        tone_prompt:
          "Storytelling misteri & konspirasi gelap Bahasa Indonesia, investigatif, tanpa klaim fakta sepihak.",
        voice_id: "id-ID-ArdiNeural",
        character_manifest_json: { characters: ["Sang Arsiparis"] },
      },
    ],
    episodes: initial.episodes ?? [
      {
        id: EPISODE_ID,
        channel_id: CHANNEL_DISTRIKLOL_ID,
        episode_number: 1,
        status: "script_approved",
        selected_script:
          "Di distrik ini, Kiko cuma mau beli es teh di warung Pak Kumis, tapi malah jadi ketua rapat RT dadakan!",
        hooks_json: [
          {
            label: "B",
            text: "Kiko Salah Masuk Rapat RT!",
            score: 92,
            isWinner: true,
          },
        ],
        storyboard_json: [
          { timeRange: "00:00-00:02", durationSec: 2 },
          { timeRange: "00:02-00:05", durationSec: 3 },
        ],
        captions_json: [],
        video_url: null,
      },
      {
        id: EPISODE_LUNA_ID,
        channel_id: CHANNEL_LUNAVAULT_ID,
        episode_number: 7,
        status: "rendering",
        selected_script:
          "Berkas nomor 007 dibuka. Catatan ekspedisi 1974 menyebut pulau misterius yang menghilang dari peta modern.",
        hooks_json: [],
        storyboard_json: [],
        captions_json: [],
        video_url: "https://storage.example.com/lunavault-007.mp4",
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
            const isCaptionsSave = Boolean(updatePayload?.captions_json);
            const isClaim =
              !isCaptionsSave && Boolean(updatePayload?.updated_at);
            const isRollback = !isCaptionsSave && !isClaim;

            if (isClaim && db.failOn.episodeClaimLost) {
              return { data: [], error: null };
            }
            if (isClaim && db.failOn.episodeClaimError) {
              return { data: null, error: db.failOn.episodeClaimError };
            }
            if (isCaptionsSave && db.failOn.throwOnCaptionsSave) {
              throw new Error("Simulated socket drop on captions_json save");
            }
            if (isCaptionsSave && db.failOn.captionsSaveError) {
              return { data: null, error: db.failOn.captionsSaveError };
            }
            if (isCaptionsSave && db.failOn.captionsSaveZeroRows) {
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

function makeValidDistriklolEvelynOutput() {
  return {
    youtubeShorts: {
      seoTitle: "Niat Beli Es Teh, Kiko Malah Jadi Ketua Rapat RT!",
      caption:
        "Apes banget Kiko hari ini, cuma mau beli es teh di warung Pak Kumis malah salah pintu. Lo pernah salah ruangan juga?",
      hashtags: ["#shorts", "#komedi", "#distriklol"],
    },
    tiktok: {
      caption:
        "POV lo cuma mau jajan es teh tapi tiba-tiba disuruh pimpin rapat warga. Kiko ada-ada aja emang!",
      hashtags: ["#fyp", "#komediabsurd", "#distriklol"],
    },
    instagramReels: {
      caption:
        "Niat hati beli es teh, pulang-pulang bawa notulen rapat RT. Drop komentar kalau lo pernah seapes Kiko!",
      hashtags: ["#reels", "#animasikomedi", "#distriklol"],
    },
    facebookReels: {
      caption:
        "Cerita kocak Kiko salah masuk ruangan di warung Pak Kumis. Menurut kalian Bara harusnya nolongin atau ketawa duluan?",
      hashtags: ["#fbreels", "#ceritalucu", "#distriklol"],
    },
  };
}

function makeValidLunaVaultEvelynOutput() {
  return {
    youtubeShorts: {
      seoTitle: "Berkas #007: Misteri Pulau 1974 yang Hilang dari Peta",
      caption:
        "Catatan ekspedisi 1974 meninggalkan tanda tanya besar soal pulau yang tak lagi tercatat di peta modern. Teori mana yang paling masuk akal?",
      hashtags: ["#shorts", "#misteri", "#lunavault"],
    },
    tiktok: {
      caption:
        "Berkas nomor 007 dibuka. Kenapa pulau dalam catatan 1974 ini lenyap dari peta? Tulis teori kamu di komentar.",
      hashtags: ["#fyp", "#misterisejarah", "#lunavault"],
    },
    instagramReels: {
      caption:
        "Arsip 1974 menyimpan koordinat pulau yang tak lagi ditemukan. Kesalahan kartografi atau anomali yang belum terjawab?",
      hashtags: ["#reels", "#arsipmisteri", "#lunavault"],
    },
    facebookReels: {
      caption:
        "Menelusuri catatan ekspedisi 1974 tentang pulau yang menghilang dari peta modern. Bagaimana pendapat Anda tentang misteri ini?",
      hashtags: ["#fbreels", "#dokumentermisteri", "#lunavault"],
    },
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
  // 1. Evelyn succeeds for Distriklol (`script_approved`, no video_url -> keeps `script_approved`)
  await test("1. Evelyn berhasil menyusun & menyimpan paket 4 platform Distriklol ke captions_json", async () => {
    const { client, db } = createMockSupabase();
    const res = await runEvelynSocialManager(
      { episodeId: EPISODE_ID, channelSlug: "distriklol" },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ userPrompt, validate }) => {
          assert.match(userPrompt, /EP #01/);
          assert.match(userPrompt, /Kiko Salah Masuk Rapat RT!/);
          const v = validate(makeValidDistriklolEvelynOutput());
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.episodeCode, "EP #01");
    assert.equal(res.episodeStatus, "script_approved"); // honest: video_url is null
    assert.equal(res.serializedCaptions.length, 4);
    assert.equal(res.serializedCaptions[0].platform, "YouTube Shorts");
    assert.ok(res.serializedCaptions[0].title);
    assert.equal(res.snapshotUnavailable, false);
    assert.equal(db.episodes[0].captions_json.length, 4);
    assert.equal(db.episodes[0].status, "script_approved");
    assert.equal(db.agentHistory[0].state, "working");
    assert.equal(db.agent_states.evelyn.state, "done");
  });

  // 2. Evelyn succeeds for LunaVault (`rendering` + `video_url` -> advances to `waiting_final_approval`)
  await test("2. Evelyn berhasil untuk LunaVault & memajukan episode rendering (dengan video_url) ke waiting_final_approval", async () => {
    const { client, db } = createMockSupabase();
    const res = await runEvelynSocialManager(
      { episodeId: EPISODE_LUNA_ID, channelSlug: "lunavault" },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ userPrompt, validate }) => {
          assert.match(userPrompt, /BERKAS #007/);
          const v = validate(makeValidLunaVaultEvelynOutput());
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.channelSlug, "lunavault");
    assert.equal(res.episodeCode, "BERKAS #007");
    assert.equal(res.episodeStatus, "waiting_final_approval");
    assert.equal(db.episodes[1].status, "waiting_final_approval");
    assert.equal(db.episodes[1].captions_json.length, 4);
    assert.equal(db.agent_states.evelyn.state, "done");
  });

  // 3. Payload validation
  await test("3. Validasi payload Evelyn menolak input tidak valid", async () => {
    assert.equal(parseEvelynRequestPayload(null).valid, false);
    assert.equal(parseEvelynRequestPayload({ episodeId: "bad" }).valid, false);
    assert.equal(
      parseEvelynRequestPayload({ episodeId: EPISODE_ID, channelSlug: "evil" })
        .valid,
      false
    );
    assert.equal(
      parseEvelynRequestPayload({ episodeId: EPISODE_ID, durationSec: -5 })
        .valid,
      false
    );
    assert.equal(
      parseEvelynRequestPayload({
        episodeId: EPISODE_ID,
        channelSlug: "distriklol",
        episodeTitle: "Judul Kustom",
        durationSec: 52,
      }).valid,
      true
    );
  });

  // 4. Episode not found & channel mismatch -> 404
  await test("4. Evelyn menolak episode tidak ditemukan atau bukan milik channel diminta (404)", async () => {
    const { client } = createMockSupabase();
    const notFound = await runEvelynSocialManager(
      { episodeId: "99999999-9999-4999-8999-999999999999" },
      { supabase: client }
    );
    assert.equal(notFound.ok, false);
    assert.equal(notFound.status, 404);

    const mismatch = await runEvelynSocialManager(
      { episodeId: EPISODE_ID, channelSlug: "lunavault" },
      { supabase: client }
    );
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.status, 404);
  });

  // 5. Missing script & disallowed episode statuses -> 409
  await test("5. Evelyn menolak script kosong & status episode tidak memenuhi syarat (409)", async () => {
    for (const badStatus of [
      "draft",
      "scripting",
      "storyboarding",
      "waiting_script_approval",
      "approved",
      "published",
    ]) {
      const { client } = createMockSupabase({
        episodes: [
          {
            id: EPISODE_ID,
            channel_id: CHANNEL_DISTRIKLOL_ID,
            episode_number: 1,
            status: badStatus,
            selected_script: "Ada naskah.",
            hooks_json: [],
            storyboard_json: [],
            captions_json: [],
            video_url: null,
          },
        ],
      });
      let aiCalled = false;
      const res = await runEvelynSocialManager(
        { episodeId: EPISODE_ID },
        {
          supabase: client,
          generateJson: async () => {
            aiCalled = true;
            return {
              ok: true,
              data: makeValidDistriklolEvelynOutput(),
              metadata: FAKE_AI_META,
            };
          },
        }
      );
      assert.equal(res.ok, false);
      assert.equal(res.status, 409);
      assert.equal(aiCalled, false);
    }

    const { client: noScriptClient } = createMockSupabase({
      episodes: [
        {
          id: EPISODE_ID,
          channel_id: CHANNEL_DISTRIKLOL_ID,
          episode_number: 1,
          status: "script_approved",
          selected_script: "   ",
          hooks_json: [],
          storyboard_json: [],
          captions_json: [],
          video_url: null,
        },
      ],
    });
    const noScript = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      { supabase: noScriptClient }
    );
    assert.equal(noScript.ok, false);
    assert.equal(noScript.status, 409);
  });

  // 6. Agent claim failure (500 / 409) & Episode claim failure (step 4B -> 409/500 & agent released)
  await test("6. Evelyn menangani gagal agent claim (500/409) & gagal episode claim step 4B (lepas agent ke idle)", async () => {
    let aiCalled = false;

    const { client: cErr } = createMockSupabase({
      failOn: { agentClaimError: { code: "XX000", message: "db error" } },
    });
    const rErr = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: cErr,
        generateJson: async () => {
          aiCalled = true;
          return {
            ok: true,
            data: makeValidDistriklolEvelynOutput(),
            metadata: FAKE_AI_META,
          };
        },
      }
    );
    assert.equal(rErr.ok, false);
    assert.equal(rErr.status, 500);
    assert.equal(aiCalled, false);

    const { client: cBusy } = createMockSupabase({
      agent_states: { evelyn: { state: "working", bubble_text: "Sibuk..." } },
    });
    const rBusy = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      { supabase: cBusy }
    );
    assert.equal(rBusy.ok, false);
    assert.equal(rBusy.status, 409);

    // Step 4B: agent claim wins, episode claim returns 0 rows -> agent released to idle, 409
    const { client: cLost, db: dbLost } = createMockSupabase({
      failOn: { episodeClaimLost: true },
    });
    const rLost = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: cLost,
        generateJson: async () => {
          aiCalled = true;
          return {
            ok: true,
            data: makeValidDistriklolEvelynOutput(),
            metadata: FAKE_AI_META,
          };
        },
      }
    );
    assert.equal(rLost.ok, false);
    assert.equal(rLost.status, 409);
    assert.equal(aiCalled, false);
    assert.equal(dbLost.agentHistory[0].state, "working");
    assert.equal(dbLost.agent_states.evelyn.state, "idle");
  });

  // 7. Concurrent requests for same episode -> only 1 succeeds, 2nd gets 409 without calling AI
  await test("7. Evelyn concurrency (mock): 2 request paralel episode sama -> hanya 1 sukses, lainnya 409 tanpa panggil AI", async () => {
    const { client, db } = createMockSupabase();
    let aiCallCount = 0;

    const [r1, r2] = await Promise.all([
      runEvelynSocialManager(
        { episodeId: EPISODE_ID },
        {
          supabase: client,
          fetchSnapshot: async () => FAKE_SNAPSHOT,
          generateJson: async ({ validate }) => {
            aiCallCount += 1;
            await new Promise((r) => setTimeout(r, 15));
            return {
              ok: true,
              data: validate(makeValidDistriklolEvelynOutput()).value,
              metadata: FAKE_AI_META,
            };
          },
        }
      ),
      runEvelynSocialManager(
        { episodeId: EPISODE_ID },
        {
          supabase: client,
          fetchSnapshot: async () => FAKE_SNAPSHOT,
          generateJson: async ({ validate }) => {
            aiCallCount += 1;
            await new Promise((r) => setTimeout(r, 15));
            return {
              ok: true,
              data: validate(makeValidDistriklolEvelynOutput()).value,
              metadata: FAKE_AI_META,
            };
          },
        }
      ),
    ]);

    assert.equal([r1, r2].filter((r) => r.ok).length, 1);
    assert.equal([r1, r2].filter((r) => !r.ok && r.status === 409).length, 1);
    assert.equal(aiCallCount, 1);
    assert.equal(db.episodes[0].captions_json.length, 4);
    assert.equal(db.agent_states.evelyn.state, "done");
  });

  // 8. AI provider failure & invalid Evelyn output (missing platform / seoTitle)
  await test("8. Evelyn menangani kegagalan AI provider & output tidak valid (kehilangan platform/seoTitle)", async () => {
    const { client: cFail, db: dbFail } = createMockSupabase();
    const rFail = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: cFail,
        generateJson: async () => ({
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: "Provider AI gagal.",
          metadata: { ...FAKE_AI_META, providerUsed: null },
        }),
      }
    );
    assert.equal(rFail.ok, false);
    assert.equal(rFail.status, 502);
    assert.equal(dbFail.agent_states.evelyn.state, "error");

    const { client: cBad, db: dbBad } = createMockSupabase();
    const rBad = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: cBad,
        generateJson: async ({ validate }) => {
          const invalid = makeValidDistriklolEvelynOutput();
          delete invalid.facebookReels;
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
    assert.equal(rBad.ok, false);
    assert.equal(rBad.status, 502);
    assert.equal(dbBad.episodes[0].captions_json.length, 0);
    assert.equal(dbBad.agent_states.evelyn.state, "error");
  });

  // 9. captions_json persistence failure ({ error }, 0 rows, & thrown exception)
  await test("9. Evelyn menangani kegagalan penyimpanan captions_json ({ error }, 0 rows, & thrown exception)", async () => {
    const { client: c1, db: db1 } = createMockSupabase({
      failOn: { captionsSaveError: { code: "XX000", message: "db full" } },
    });
    const r1 = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: c1,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolEvelynOutput()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(r1.ok, false);
    assert.equal(r1.status, 500);
    assert.equal(db1.agent_states.evelyn.state, "error");

    const { client: c2, db: db2 } = createMockSupabase({
      failOn: { captionsSaveZeroRows: true },
    });
    const r2 = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: c2,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolEvelynOutput()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(r2.ok, false);
    assert.equal(r2.status, 409);
    assert.equal(db2.agent_states.evelyn.state, "error");

    const { client: c3, db: db3 } = createMockSupabase({
      failOn: { throwOnCaptionsSave: true },
    });
    const r3 = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: c3,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolEvelynOutput()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(r3.ok, false);
    assert.equal(r3.status, 500);
    assert.equal(db3.agent_states.evelyn.state, "error");
  });

  // 10. Rollback failure & agent cleanup failure -> cleanupWarning
  await test("10. Evelyn mendeteksi kegagalan rollback & kegagalan cleanup agent via cleanupWarning", async () => {
    const { client: cRb, db: dbRb } = createMockSupabase({
      failOn: {
        captionsSaveError: { code: "XX000", message: "save failed" },
        episodeRollbackError: { code: "XX000", message: "rollback failed" },
      },
    });
    const rRb = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: cRb,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolEvelynOutput()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(rRb.ok, false);
    assert.equal(rRb.status, 500);
    assert.ok(typeof rRb.cleanupWarning === "string" && rRb.cleanupWarning.length > 0);
    assert.equal(dbRb.agent_states.evelyn.state, "error"); // still attempted!

    const { client: cAg } = createMockSupabase({
      failOn: {
        episodeClaimLost: true,
        agentCleanupError: { code: "XX000", message: "agent release failed" },
      },
    });
    const rAg = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      { supabase: cAg }
    );
    assert.equal(rAg.ok, false);
    assert.equal(rAg.status, 409);
    assert.ok(typeof rAg.cleanupWarning === "string" && rAg.cleanupWarning.length > 0);
  });

  // 11. Post-persist agent `done` sync failure -> partialPersist (captions preserved, no false 200)
  await test("11. Evelyn: sinkronisasi agent done gagal pasca-simpan -> captions tetap tersimpan & respons partialPersist (500)", async () => {
    const { client, db } = createMockSupabase({
      failOn: { agentDoneError: { code: "XX000", message: "agent_states down" } },
    });
    const res = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolEvelynOutput()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.deepEqual(res.partialPersist, {
      captionsSaved: true,
      platformCount: 4,
      agentStateSynced: false,
    });
    assert.equal(db.episodes[0].captions_json.length, 4);
  });

  // 12. Snapshot failure after commit -> captions preserved & ok: true with snapshotUnavailable: true
  await test("12. Evelyn: snapshot gagal setelah persistensi -> captions tetap berhasil (ok: true, snapshotUnavailable: true)", async () => {
    const { client, db } = createMockSupabase();
    const res = await runEvelynSocialManager(
      { episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => {
          throw new Error("Snapshot RPC timeout");
        },
        generateJson: async ({ validate }) => ({
          ok: true,
          data: validate(makeValidDistriklolEvelynOutput()).value,
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(res.ok, true);
    assert.equal(res.snapshot, null);
    assert.equal(res.snapshotUnavailable, true);
    assert.equal(db.episodes[0].captions_json.length, 4);
    assert.equal(db.agent_states.evelyn.state, "done");
  });

  // 13. Route POST /api/ai/evelyn: CEO auth (401), rate limit (429), validation (400), & partialPersist/cleanupWarning forwarding
  await test("13. Route POST /api/ai/evelyn: auth CEO (401), rate limit (429), validasi (400), & teruskan partialPersist/cleanupWarning", async () => {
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

    const evelynRoute = loadTsModule(
      path.join(SRC_ROOT, "app/api/ai/evelyn/route.ts"),
      {
        "next/server": nextMock,
        "@/lib/auth": {
          SESSION_COOKIE_NAME: "curiohouse_session",
          verifySessionToken: async () => authAllowed,
        },
        "@/lib/ai/rate-limit": {
          deriveAiRateLimitKey: () => "ceo-ai:evelyn-test",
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
                  retryAfterSeconds: 25,
                  resetAt: 0,
                },
        },
        "@/lib/supabase/server": {
          getSupabaseEnvStatus: () => ({ hasUrl: true, hasServerSecretKey: true }),
        },
        "@/lib/ai/agents/evelyn": {
          parseEvelynRequestPayload,
          runEvelynSocialManager: async () => ({
            ok: false,
            status: 500,
            error:
              "Materi publikasi 4 platform berhasil disimpan ke episode, tetapi gagal menyinkronkan status akhir Evelyn.",
            partialPersist: {
              captionsSaved: true,
              platformCount: 4,
              agentStateSynced: false,
            },
            cleanupWarning: "Pelepasan lock status Evelyn di database gagal.",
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

    authAllowed = false;
    assert.equal((await evelynRoute.POST(makeReq(undefined, {}))).status, 401);

    authAllowed = true;
    rateAllowed = false;
    const rl = await evelynRoute.POST(
      makeReq("valid-tok", { episodeId: EPISODE_ID })
    );
    assert.equal(rl.status, 429);
    assert.equal(rl.headers.get("retry-after"), "25");

    rateAllowed = true;
    assert.equal(
      (await evelynRoute.POST(makeReq("valid-tok", { episodeId: "bad" })))
        .status,
      400
    );

    const partialRes = await evelynRoute.POST(
      makeReq("valid-tok", { episodeId: EPISODE_ID })
    );
    assert.equal(partialRes.status, 500);
    const body = await partialRes.json();
    assert.equal(body.ok, false);
    assert.deepEqual(body.partialPersist, {
      captionsSaved: true,
      platformCount: 4,
      agentStateSynced: false,
    });
    assert.equal(
      body.cleanupWarning,
      "Pelepasan lock status Evelyn di database gagal."
    );
  });

  const passed = results.filter((r) => r.ok).length;
  console.log(
    `\nSUMMARY: ${passed}/${results.length} Evelyn unit tests passed.`
  );
}

run();
