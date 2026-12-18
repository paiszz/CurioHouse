/**
 * Phase 1D.3.3 + 1D.3.3.1 + 1D.3.3.2 — Offline Unit Tests for Nolan & Tifa
 *
 * Covers:
 * - Atomic batch insert, duplicate detection, & 23505 handling (Nolan)
 * - Conditional agent_states & episodes claims (step 4A & step 4B)
 * - Exception-safe cleanup, guarded rollback, & rollback error detection
 * - Explicit partial persistence on ideas_ledger & agent_states sync failures
 * - Post-commit snapshot failure isolation (`snapshotUnavailable: true`)
 * - Route-level CEO auth (401), rate limit (429), validation (400), & `partialPersist` forwarding
 *
 * 100% offline: uses in-memory mock Supabase client & mock AI router/fetch.
 * Zero real API keys, zero internet requests, zero remote DB mutations.
 * Note: In-memory mock tests verify application query structure and control flow;
 * they do NOT prove PostgreSQL MVCC locking or multi-connection concurrency.
 *
 * Run from `web/`:
 *   node tests/ai-nolan-tifa.test.mjs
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

const { parseNolanRequestPayload, runNolanResearch } = loadTsModule(
  path.join(SRC_ROOT, "lib/ai/agents/nolan.ts")
);
const { parseTifaRequestPayload, runTifaScriptwriter } = loadTsModule(
  path.join(SRC_ROOT, "lib/ai/agents/tifa.ts")
);
const { generateStructuredJson } = loadTsModule(
  path.join(SRC_ROOT, "lib/ai/router.ts")
);

const CHANNEL_ID = "11111111-1111-4111-8111-111111111111";
const EPISODE_ID = "22222222-2222-4222-8222-222222222222";
const IDEA_ID = "33333333-3333-4333-8333-333333333333";

const FAKE_SNAPSHOT = {
  ok: true,
  mode: "live",
  updatedAt: "2026-11-28T00:00:00.000Z",
  fingerprint: "mock-fp",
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
      latencyMs: 12,
    },
  ],
  fallbackUsed: false,
  latencyMs: 12,
};

function matchesFilters(row, filters) {
  return filters.every(([opType, col, val]) => {
    if (opType === "in") {
      return Array.isArray(val) && val.includes(row[col]);
    }
    return row[col] === val;
  });
}

/**
 * In-memory mock Supabase client supporting:
 * - `.eq()` and `.in()` conditional filters
 * - Atomic batch `insert(rows[])` on `ideas_ledger`
 * - `.update(...).select(...)` returning matched/updated rows
 * - Injectable returned `{ error }`, thrown exceptions, zero-row conditional updates,
 *   agent_states update failures, and episode rollback failures.
 */
function createMockSupabase(initial = {}) {
  const defaultAgentStates = {
    nolan: {
      agent_id: "nolan",
      state: "idle",
      bubble_text: "Standby.",
      current_episode_id: null,
    },
    tifa: {
      agent_id: "tifa",
      state: "idle",
      bubble_text: "Standby.",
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
        id: CHANNEL_ID,
        slug: "distriklol",
        name: "Distriklol",
        style_type: "hybrid_25d",
        tone_prompt: "Komedi absurd Bahasa Indonesia santai (gue/lo).",
        voice_id: "id-ID-ArdiNeural",
        character_manifest_json: { characters: ["Kiko", "Bara", "Pak Kumis"] },
      },
    ],
    episodes: initial.episodes ?? [
      {
        id: EPISODE_ID,
        channel_id: CHANNEL_ID,
        episode_number: 1,
        status: "draft",
        hooks_json: [],
        selected_script: null,
        hook_score: 0,
        hype_score: 0,
      },
    ],
    ideas_ledger: initial.ideas_ledger ?? [
      {
        id: IDEA_ID,
        channel_id: CHANNEL_ID,
        title: "Kiko Salah Naik Angkot",
        summary: "Kiko ketiduran di angkot dan sampai ke luar kota.",
        source_url: null,
        status: "new",
        created_at: "2026-11-28T00:00:00.000Z",
      },
    ],
    agent_states: mergedAgentStates,
    agentHistory: [],
    ideasInsertCalls: 0,
    failOn: initial.failOn ?? {},
  };

  let ideaSeq = 100;

  const client = {
    from(table) {
      let op = "select";
      let filters = [];
      let insertPayload = null;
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
            const isScriptSave = Boolean(updatePayload?.selected_script);
            const isClaim =
              !isScriptSave &&
              (updatePayload?.status === "scripting" ||
                updatePayload?.status === "researching");
            const isRollback =
              !isScriptSave &&
              !isClaim &&
              filters.some(
                ([t, col, val]) =>
                  t === "eq" &&
                  col === "status" &&
                  (val === "scripting" || val === "researching")
              );

            if (isClaim && db.failOn.episodeClaimLost) {
              return { data: [], error: null };
            }
            if (isClaim && db.failOn.episodeClaimError) {
              return { data: null, error: db.failOn.episodeClaimError };
            }
            if (isScriptSave && db.failOn.throwOnEpisodesSave) {
              throw new Error("Simulated socket drop on episodes save");
            }
            if (isScriptSave && db.failOn.episodesUpdate) {
              return {
                data: null,
                error: { code: "XX000", message: "disk full" },
              };
            }
            if (isScriptSave && db.failOn.episodeSaveZeroRows) {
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

        if (table === "ideas_ledger") {
          if (op === "select") {
            const rows = db.ideas_ledger.filter((r) =>
              matchesFilters(r, filters)
            );
            return { data: rows, error: null };
          }
          if (op === "insert") {
            db.ideasInsertCalls += 1;
            if (db.failOn.throwOnIdeasInsert) {
              throw new Error("Simulated network drop on ideas_ledger insert");
            }
            const rows = Array.isArray(insertPayload)
              ? insertPayload
              : [insertPayload];

            if (db.failOn.ideasInsertError) {
              return {
                data: null,
                error: db.failOn.ideasInsertError,
              };
            }

            const seenBatchKeys = new Set();
            for (const item of rows) {
              const normKey = `${item.channel_id}::${item.title.trim().toLowerCase()}`;
              const dupInDb = db.ideas_ledger.find(
                (r) =>
                  r.channel_id === item.channel_id &&
                  r.title.trim().toLowerCase() ===
                    item.title.trim().toLowerCase()
              );
              if (dupInDb || seenBatchKeys.has(normKey)) {
                return {
                  data: null,
                  error: { code: "23505", message: "duplicate key" },
                };
              }
              seenBatchKeys.add(normKey);
            }

            const created = rows.map((item) => {
              ideaSeq += 1;
              return {
                id: `44444444-4444-4444-8444-444444440${ideaSeq}`,
                ...item,
                created_at: new Date().toISOString(),
              };
            });
            db.ideas_ledger.push(...created);
            return { data: created, error: null };
          }
          if (op === "update") {
            if (db.failOn.ideasUpdateError) {
              return {
                data: null,
                error: db.failOn.ideasUpdateError,
              };
            }
            const updated = [];
            for (const row of db.ideas_ledger) {
              if (matchesFilters(row, filters)) {
                Object.assign(row, updatePayload);
                updated.push({ ...row });
              }
            }
            return { data: updated, error: null };
          }
        }

        if (table === "agent_states" && op === "update") {
          const isClaimOp = filters.some(([t, col]) => t === "in" && col === "state");
          if (isClaimOp && db.failOn.agentClaimError) {
            return { data: null, error: db.failOn.agentClaimError };
          }
          if (
            updatePayload?.state === "done" &&
            db.failOn.agentDoneError
          ) {
            return { data: null, error: db.failOn.agentDoneError };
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
        insert(row) {
          op = "insert";
          insertPayload = row;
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
        order() {
          return builder;
        },
        limit() {
          return exec();
        },
        maybeSingle: async () => {
          const res = await exec();
          if (res.error) return res;
          return { data: res.data?.[0] ?? null, error: null };
        },
        single: async () => {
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

function makeValidNolanOutput(
  titles = ["Ide Baru A", "Ide Baru B", "Ide Baru C"],
  sourceRef = null
) {
  return {
    ideas: titles.map((t) => ({
      title: t,
      summary: `Ringkasan untuk ${t}`,
      sourceReference: sourceRef,
      relevanceReason: "Cocok dengan komedi absurd Distriklol.",
      duplicateCheck: {
        normalizedTitle: t.toLowerCase(),
        isPotentialDuplicate: false,
        matchedExistingTitle: null,
        duplicateReason: null,
      },
    })),
  };
}

function makeValidTifaOutput(estimatedDurationSec = 52) {
  return {
    hooks: [
      {
        label: "A",
        text: "Hook A cepat",
        score: 78,
        rationale: "Cukup kuat",
        isWinner: false,
      },
      {
        label: "B",
        text: "Di distrik ini, Kiko salah naik angkot sampai provinsi sebelah!",
        score: 93,
        rationale: "Paling bikin penasaran",
        isWinner: true,
      },
      {
        label: "C",
        text: "Hook C alternatif",
        score: 81,
        rationale: "Oke",
        isWinner: false,
      },
    ],
    selectedHookLabel: "B",
    hypeScore: 90,
    estimatedDurationSec,
    fullScript:
      "Di distrik ini, Kiko cuma mau ke warung...\nTapi malah ketiduran di angkot...",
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
  // === BASELINE & PHASE 1D.3.3.1 TESTS (1-13) ===

  await test("1. Nolan berhasil menghasilkan & menyimpan 3 ide unik via batch insert tunggal", async () => {
    const { client, db } = createMockSupabase();
    const res = await runNolanResearch(
      {
        channelSlug: "distriklol",
        topic: "Keseharian warung",
        episodeId: EPISODE_ID,
      },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidNolanOutput());
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.snapshotUnavailable, false);
    assert.deepEqual(res.snapshot, FAKE_SNAPSHOT);
    assert.equal(res.savedIdeas.length, 3);
    assert.equal(res.skippedDuplicatesCount, 0);
    assert.equal(db.ideasInsertCalls, 1);
    assert.equal(db.ideas_ledger.length, 4);
    assert.equal(db.agent_states.nolan.state, "done");
    assert.equal(db.agentHistory[0].state, "working");
    assert.equal(db.episodes[0].status, "researching");
  });

  await test("2. Nolan menolak duplikasi (riwayat ide & konflik batch 23505 tanpa data parsial)", async () => {
    const { client, db } = createMockSupabase();
    const resA = await runNolanResearch(
      { channelSlug: "distriklol" },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(
            makeValidNolanOutput([
              "Kiko Salah Naik Angkot",
              "Bara Jualan Es Kepal Kosong",
              "Pak Kumis Lupa Password WiFi RT",
            ])
          );
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(resA.ok, true);
    assert.equal(resA.savedIdeas.length, 2);
    assert.equal(resA.skippedDuplicatesCount, 1);
    assert.equal(db.ideasInsertCalls, 1);

    const { client: clientB, db: dbB } = createMockSupabase();
    const resB = await runNolanResearch(
      { channelSlug: "distriklol", episodeId: EPISODE_ID },
      {
        supabase: clientB,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          dbB.ideas_ledger.push({
            id: "99999999-9999-4999-8999-999999999999",
            channel_id: CHANNEL_ID,
            title: "Ide Baru B",
            summary: "Disisipkan proses paralel",
            source_url: null,
            status: "new",
            created_at: "2026-11-28T00:01:00.000Z",
          });
          const v = validate(makeValidNolanOutput());
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(resB.ok, false);
    assert.equal(resB.status, 409);
    assert.equal(dbB.ideasInsertCalls, 1);
    assert.equal(dbB.ideas_ledger.length, 2);
    assert.equal(dbB.agent_states.nolan.state, "idle");
    assert.equal(dbB.episodes[0].status, "draft");
  });

  await test("3. Nolan menolak sumber karangan saat tidak ada referensi input (hasProvidedSource: false)", async () => {
    const { client, db } = createMockSupabase();
    const prevKey = process.env.GEMINI_API_KEY;
    const prevGroq = process.env.GROQ_API_KEY;
    const prevOr = process.env.OPENROUTER_API_KEY;
    process.env.GEMINI_API_KEY = "dummy-gemini-key";
    delete process.env.GROQ_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    try {
      const res = await runNolanResearch(
        { channelSlug: "distriklol", topic: "Tanpa referensi" },
        {
          supabase: client,
          fetchSnapshot: async () => FAKE_SNAPSHOT,
          generateJson: (opts) =>
            generateStructuredJson({
              ...opts,
              fetchImpl: async () =>
                new Response(
                  JSON.stringify({
                    candidates: [
                      {
                        content: {
                          parts: [
                            {
                              text: JSON.stringify(
                                makeValidNolanOutput(
                                  ["Ide A", "Ide B", "Ide C"],
                                  "https://karangan-llm.example.com/fake"
                                )
                              ),
                            },
                          ],
                        },
                      },
                    ],
                  }),
                  {
                    status: 200,
                    headers: { "Content-Type": "application/json" },
                  }
                ),
            }),
        }
      );

      assert.equal(res.ok, false);
      assert.equal(res.status, 502);
      assert.equal(res.aiMetadata.attempts[0].reason, "validation_failed");
      assert.equal(db.ideas_ledger.length, 1);
      assert.equal(db.agent_states.nolan.state, "error");
    } finally {
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
      if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = prevGroq;
      if (prevOr === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prevOr;
    }
  });

  await test("4. Nolan menangani kegagalan provider & kegagalan batch insert non-23505 tanpa data parsial", async () => {
    const { client: c1, db: db1 } = createMockSupabase();
    const failProvider = await runNolanResearch(
      { channelSlug: "distriklol", episodeId: EPISODE_ID },
      {
        supabase: c1,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async () => ({
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: "Layanan AI sedang sibuk.",
          metadata: { ...FAKE_AI_META, providerUsed: null },
        }),
      }
    );
    assert.equal(failProvider.ok, false);
    assert.equal(failProvider.status, 502);
    assert.equal(db1.agent_states.nolan.state, "error");
    assert.equal(db1.episodes[0].status, "draft");

    const { client: c2, db: db2 } = createMockSupabase({
      failOn: { ideasInsertError: { code: "XX000", message: "db error" } },
    });
    const failDb = await runNolanResearch(
      { channelSlug: "distriklol", episodeId: EPISODE_ID },
      {
        supabase: c2,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidNolanOutput());
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(failDb.ok, false);
    assert.equal(failDb.status, 500);
    assert.equal(db2.ideasInsertCalls, 1);
    assert.equal(db2.ideas_ledger.length, 1);
    assert.equal(db2.agent_states.nolan.state, "error");
    assert.equal(db2.episodes[0].status, "draft");
  });

  await test("5. Nolan menolak request paralel saat status Nolan sudah working (409)", async () => {
    const { client, db } = createMockSupabase({
      agent_states: {
        nolan: { state: "working", bubble_text: "Sedang riset..." },
      },
    });
    let aiCalled = false;
    const res = await runNolanResearch(
      { channelSlug: "distriklol", episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async () => {
          aiCalled = true;
          return { ok: true, data: makeValidNolanOutput(), metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 409);
    assert.equal(aiCalled, false);
    assert.equal(db.agent_states.nolan.state, "working");
    assert.equal(db.episodes[0].status, "draft");
  });

  await test("6. Tifa berhasil menghasilkan 3 hook A/B/C, skor, & skrip 45-60s dan menyimpan ke episode", async () => {
    const { client, db } = createMockSupabase();
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(52));
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.snapshotUnavailable, false);
    assert.equal(res.scriptResult.selectedHookLabel, "B");
    assert.equal(res.scriptResult.hookScore, 93);
    assert.equal(res.scriptResult.hypeScore, 90);
    assert.equal(db.episodes[0].status, "scripting");
    assert.equal(db.episodes[0].hook_score, 93);
    assert.equal(db.episodes[0].hype_score, 90);
    assert.equal(db.episodes[0].hooks_json.length, 3);
    assert.ok(db.episodes[0].selected_script.includes("Kiko"));
    assert.equal(db.ideas_ledger[0].status, "selected");
    assert.equal(db.agentHistory[0].state, "on_fire");
    assert.equal(db.agent_states.tifa.state, "done");
  });

  await test("7. Tifa menolak output tidak valid & mendukung durasi default maupun kustom", async () => {
    const { client: cInvalid, db: dbInvalid } = createMockSupabase();
    const badRes = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: cInvalid,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(25));
          assert.equal(v.valid, false);
          return {
            ok: false,
            code: "ALL_PROVIDERS_FAILED",
            error: "Output tidak valid.",
            metadata: { ...FAKE_AI_META, providerUsed: null },
          };
        },
      }
    );
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 502);
    assert.equal(dbInvalid.episodes[0].status, "draft");
    assert.equal(dbInvalid.agent_states.tifa.state, "error");

    const { client: cCustom } = createMockSupabase();
    const customRes = await runTifaScriptwriter(
      {
        episodeId: EPISODE_ID,
        ideaId: IDEA_ID,
        targetDurationSec: { min: 30, max: 40 },
      },
      {
        supabase: cCustom,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ systemPrompt, validate }) => {
          assert.match(systemPrompt, /30–40 detik/);
          const v = validate(makeValidTifaOutput(35));
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(customRes.ok, true);
    assert.equal(customRes.scriptResult.estimatedDurationSec, 35);
  });

  await test("8. Tifa menangani kegagalan penyimpanan episode secara aman", async () => {
    const { client, db } = createMockSupabase({
      failOn: { episodesUpdate: true },
    });
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(50));
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.equal(db.episodes[0].status, "draft");
    assert.equal(db.agent_states.tifa.state, "error");
  });

  await test("9. Tifa menolak episode dengan status awal tidak diizinkan (scripting / approved)", async () => {
    for (const disallowedStatus of ["scripting", "approved", "published"]) {
      const { client, db } = createMockSupabase({
        episodes: [
          {
            id: EPISODE_ID,
            channel_id: CHANNEL_ID,
            episode_number: 1,
            status: disallowedStatus,
            hooks_json: [],
            selected_script: "Naskah lama yang aman",
            hook_score: 88,
            hype_score: 85,
          },
        ],
      });
      let aiCalled = false;
      const res = await runTifaScriptwriter(
        { episodeId: EPISODE_ID, ideaId: IDEA_ID },
        {
          supabase: client,
          fetchSnapshot: async () => FAKE_SNAPSHOT,
          generateJson: async () => {
            aiCalled = true;
            return { ok: true, data: makeValidTifaOutput(50), metadata: FAKE_AI_META };
          },
        }
      );
      assert.equal(res.ok, false);
      assert.equal(res.status, 409);
      assert.equal(aiCalled, false);
      assert.equal(db.episodes[0].status, disallowedStatus);
      assert.equal(db.episodes[0].selected_script, "Naskah lama yang aman");
    }
  });

  await test("10. Tifa concurrency (step 4A): 2 request paralel pada episode sama -> hanya 1 sukses, lainnya 409 tanpa memanggil AI", async () => {
    const { client, db } = createMockSupabase();
    let aiCallCount = 0;

    const [res1, res2] = await Promise.all([
      runTifaScriptwriter(
        { episodeId: EPISODE_ID, ideaId: IDEA_ID },
        {
          supabase: client,
          fetchSnapshot: async () => FAKE_SNAPSHOT,
          generateJson: async ({ validate }) => {
            aiCallCount += 1;
            await new Promise((r) => setTimeout(r, 15));
            const v = validate(makeValidTifaOutput(54));
            return { ok: true, data: v.value, metadata: FAKE_AI_META };
          },
        }
      ),
      runTifaScriptwriter(
        { episodeId: EPISODE_ID, ideaId: IDEA_ID },
        {
          supabase: client,
          fetchSnapshot: async () => FAKE_SNAPSHOT,
          generateJson: async ({ validate }) => {
            aiCallCount += 1;
            await new Promise((r) => setTimeout(r, 15));
            const v = validate(makeValidTifaOutput(50));
            return { ok: true, data: v.value, metadata: FAKE_AI_META };
          },
        }
      ),
    ]);

    const successes = [res1, res2].filter((r) => r.ok);
    const conflicts = [res1, res2].filter((r) => !r.ok && r.status === 409);

    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 1);
    assert.equal(aiCallCount, 1);
    assert.equal(db.episodes[0].status, "scripting");
    assert.ok(db.episodes[0].selected_script.includes("Kiko"));
    assert.equal(db.agent_states.tifa.state, "done");
  });

  await test("11. Tifa: request kedua yang ditolak/gagal tidak dapat merusak atau rollback naskah yang sudah tersimpan", async () => {
    const { client, db } = createMockSupabase();
    const first = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(52));
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(first.ok, true);
    const savedScript = db.episodes[0].selected_script;

    const second = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async () => ({
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: "Should never be reached",
          metadata: FAKE_AI_META,
        }),
      }
    );
    assert.equal(second.ok, false);
    assert.equal(second.status, 409);
    assert.equal(db.episodes[0].status, "scripting");
    assert.equal(db.episodes[0].selected_script, savedScript);
    assert.equal(db.agent_states.tifa.state, "done");
  });

  await test("12. Tifa: kegagalan update ideas_ledger setelah episode tersimpan dilaporkan sebagai partial failure (tidak rollback skrip, Tifa error)", async () => {
    const { client, db } = createMockSupabase({
      failOn: {
        ideasUpdateError: { code: "XX000", message: "ideas_ledger write failed" },
      },
    });
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(52));
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.deepEqual(res.partialPersist, {
      episodeSaved: true,
      ideaStatusUpdated: false,
      agentStateSynced: true,
    });
    assert.equal(db.episodes[0].status, "scripting");
    assert.ok(db.episodes[0].selected_script.includes("Kiko"));
    assert.equal(db.episodes[0].hook_score, 93);
    assert.equal(db.ideas_ledger[0].status, "new");
    assert.equal(db.agent_states.tifa.state, "error");
  });

  await test("13. Validasi input ketat, autentikasi CEO (401), dan rate limit (429) pada route Nolan & Tifa", async () => {
    assert.equal(parseNolanRequestPayload({ channelSlug: "evil" }).valid, false);
    assert.equal(
      parseNolanRequestPayload({
        channelSlug: "distriklol",
        sourceUrl: "javascript:alert(1)",
      }).valid,
      false
    );
    assert.equal(
      parseNolanRequestPayload({
        channelSlug: "distriklol",
        sourceUrl: "https://youtube.com/watch?v=abc",
        desiredCount: 4,
      }).valid,
      true
    );
    assert.equal(
      parseTifaRequestPayload({ episodeId: "bad", ideaId: IDEA_ID }).valid,
      false
    );
    assert.equal(
      parseTifaRequestPayload({ episodeId: EPISODE_ID, ideaId: IDEA_ID }).valid,
      true
    );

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
    const sharedOverrides = {
      "next/server": nextMock,
      "@/lib/auth": {
        SESSION_COOKIE_NAME: "curiohouse_session",
        verifySessionToken: async () => authAllowed,
      },
      "@/lib/ai/rate-limit": {
        deriveAiRateLimitKey: () => "ceo-ai:test",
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
                retryAfterSeconds: 42,
                resetAt: 0,
              },
      },
      "@/lib/supabase/server": {
        getSupabaseEnvStatus: () => ({ hasUrl: true, hasServerSecretKey: true }),
      },
    };

    const nolanRoute = loadTsModule(
      path.join(SRC_ROOT, "app/api/ai/nolan/route.ts"),
      sharedOverrides
    );
    const tifaRoute = loadTsModule(
      path.join(SRC_ROOT, "app/api/ai/tifa/route.ts"),
      sharedOverrides
    );

    const makeReq = (cookie, body) => ({
      cookies: {
        get: (n) =>
          n === "curiohouse_session" && cookie ? { value: cookie } : undefined,
      },
      json: async () => body,
    });

    authAllowed = false;
    assert.equal((await nolanRoute.POST(makeReq(undefined, {}))).status, 401);
    assert.equal((await tifaRoute.POST(makeReq(undefined, {}))).status, 401);

    authAllowed = true;
    rateAllowed = false;
    const rlNolan = await nolanRoute.POST(
      makeReq("valid-tok", { channelSlug: "distriklol" })
    );
    assert.equal(rlNolan.status, 429);
    assert.equal(rlNolan.headers.get("retry-after"), "42");
    const rlTifa = await tifaRoute.POST(
      makeReq("valid-tok", { episodeId: EPISODE_ID, ideaId: IDEA_ID })
    );
    assert.equal(rlTifa.status, 429);

    rateAllowed = true;
    assert.equal(
      (await nolanRoute.POST(makeReq("valid-tok", { channelSlug: "bad" })))
        .status,
      400
    );
    assert.equal(
      (await tifaRoute.POST(makeReq("valid-tok", { episodeId: "bad" }))).status,
      400
    );
  });

  // === PHASE 1D.3.3.2 — NOLAN HARDENING TESTS (14-19) ===

  await test("14. Nolan: agent claim berhasil tetapi episode claim kalah (step 4B) -> agent dilepas ke idle, AI tidak dipanggil, 409", async () => {
    const { client, db } = createMockSupabase({
      failOn: { episodeClaimLost: true },
    });
    let aiCalled = false;
    const res = await runNolanResearch(
      { channelSlug: "distriklol", episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async () => {
          aiCalled = true;
          return { ok: true, data: makeValidNolanOutput(), metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 409);
    assert.equal(aiCalled, false);
    assert.equal(db.agentHistory[0].state, "working");
    assert.equal(db.agent_states.nolan.state, "idle"); // released!
  });

  await test("15. Nolan: thrown exception setelah claim -> episode di-rollback ke draft dan Nolan jadi error", async () => {
    const { client, db } = createMockSupabase();
    const res = await runNolanResearch(
      { channelSlug: "distriklol", episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async () => {
          throw new Error("Simulated unexpected crash during AI call");
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.equal(db.episodes[0].status, "draft"); // rolled back!
    assert.equal(db.agent_states.nolan.state, "error"); // NOT stuck working!
  });

  await test("16. Nolan: update agent_states done mengembalikan { error } -> tidak ada respons sukses penuh, ide tetap tersimpan", async () => {
    const { client, db } = createMockSupabase({
      failOn: { agentDoneError: { code: "XX000", message: "agent_states down" } },
    });
    const res = await runNolanResearch(
      { channelSlug: "distriklol", episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidNolanOutput());
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.deepEqual(res.partialPersist, {
      ideasSaved: true,
      savedIdeasCount: 3,
      agentStateSynced: false,
    });
    assert.equal(db.ideas_ledger.length, 4); // 3 ideas remain saved!
  });

  await test("17. Nolan: rollback episode mengembalikan { error } -> kegagalan cleanup terdeteksi (cleanupWarning) & Nolan tetap diset error", async () => {
    const { client, db } = createMockSupabase({
      failOn: {
        ideasInsertError: { code: "XX000", message: "insert failed" },
        episodeRollbackError: { code: "XX000", message: "rollback failed" },
      },
    });
    const res = await runNolanResearch(
      { channelSlug: "distriklol", episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidNolanOutput());
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.ok(typeof res.cleanupWarning === "string" && res.cleanupWarning.length > 0);
    assert.equal(db.agent_states.nolan.state, "error"); // agent still released despite rollback failure
  });

  await test("18. Nolan: snapshot gagal setelah batch INSERT sukses -> ide tetap dianggap berhasil (ok: true, snapshotUnavailable: true)", async () => {
    const { client, db } = createMockSupabase();
    const res = await runNolanResearch(
      { channelSlug: "distriklol", episodeId: EPISODE_ID },
      {
        supabase: client,
        fetchSnapshot: async () => {
          throw new Error("Transient snapshot read timeout");
        },
        generateJson: async ({ validate }) => {
          const v = validate(makeValidNolanOutput());
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, true);
    assert.equal(res.snapshot, null);
    assert.equal(res.snapshotUnavailable, true);
    assert.equal(res.savedIdeas.length, 3);
    assert.equal(db.ideas_ledger.length, 4);
    assert.equal(db.agent_states.nolan.state, "done");
  });

  await test("19. Nolan: agent claim mengembalikan { error } -> 500 & AI tidak dipanggil", async () => {
    const { client } = createMockSupabase({
      failOn: { agentClaimError: { code: "XX000", message: "agent table locked" } },
    });
    let aiCalled = false;
    const res = await runNolanResearch(
      { channelSlug: "distriklol" },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async () => {
          aiCalled = true;
          return { ok: true, data: makeValidNolanOutput(), metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.equal(aiCalled, false);
  });

  // === PHASE 1D.3.3.2 — TIFA HARDENING TESTS (20-27) ===

  await test("20. Tifa: agent claim berhasil tetapi episode claim kalah (step 4B) -> agent dilepas ke idle, AI tidak dipanggil, 409", async () => {
    const { client, db } = createMockSupabase({
      failOn: { episodeClaimLost: true },
    });
    let aiCalled = false;
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async () => {
          aiCalled = true;
          return { ok: true, data: makeValidTifaOutput(52), metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 409);
    assert.equal(aiCalled, false);
    assert.equal(db.agentHistory[0].state, "on_fire");
    assert.equal(db.agent_states.tifa.state, "idle"); // released!
  });

  await test("21. Tifa: thrown exception sebelum script tersimpan -> guarded rollback ke draft dan Tifa jadi error", async () => {
    const { client, db } = createMockSupabase({
      failOn: { throwOnEpisodesSave: true },
    });
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(52));
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.equal(db.episodes[0].status, "draft"); // rolled back!
    assert.equal(db.agent_states.tifa.state, "error"); // NOT stuck on_fire!
  });

  await test("22. Tifa: update agent_states done gagal setelah script tersimpan -> script tetap ada & respons laporkan partial failure", async () => {
    const { client, db } = createMockSupabase({
      failOn: { agentDoneError: { code: "XX000", message: "agent_states down" } },
    });
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(52));
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.deepEqual(res.partialPersist, {
      episodeSaved: true,
      ideaStatusUpdated: true,
      agentStateSynced: false,
    });
    assert.equal(db.episodes[0].status, "scripting");
    assert.ok(db.episodes[0].selected_script.includes("Kiko")); // preserved!
    assert.equal(db.ideas_ledger[0].status, "selected"); // preserved!
  });

  await test("23. Tifa: episode script save mengembalikan 0 row -> ditolak 409, tidak dianggap berhasil", async () => {
    const { client, db } = createMockSupabase({
      failOn: { episodeSaveZeroRows: true },
    });
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(52));
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 409);
    assert.equal(db.agent_states.tifa.state, "error");
    assert.equal(db.ideas_ledger[0].status, "new");
  });

  await test("24. Tifa: rollback episode mengembalikan { error } -> cleanupWarning terdeteksi & Tifa tetap dicoba diset error", async () => {
    const { client, db } = createMockSupabase({
      failOn: {
        episodesUpdate: true,
        episodeRollbackError: { code: "XX000", message: "rollback failed" },
      },
    });
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(52));
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.ok(typeof res.cleanupWarning === "string" && res.cleanupWarning.length > 0);
    assert.equal(db.agent_states.tifa.state, "error");
  });

  await test("25. Tifa: snapshot gagal setelah script tersimpan -> script tetap ada & hasil utama ok: true (snapshotUnavailable: true)", async () => {
    const { client, db } = createMockSupabase();
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => {
          throw new Error("Snapshot RPC timeout");
        },
        generateJson: async ({ validate }) => {
          const v = validate(makeValidTifaOutput(52));
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, true);
    assert.equal(res.snapshot, null);
    assert.equal(res.snapshotUnavailable, true);
    assert.ok(db.episodes[0].selected_script.includes("Kiko"));
    assert.equal(db.ideas_ledger[0].status, "selected");
    assert.equal(db.agent_states.tifa.state, "done");
  });

  await test("26. Tifa: agent claim mengembalikan { error } -> 500 & AI tidak dipanggil", async () => {
    const { client } = createMockSupabase({
      failOn: { agentClaimError: { code: "XX000", message: "agent table error" } },
    });
    let aiCalled = false;
    const res = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async () => {
          aiCalled = true;
          return { ok: true, data: makeValidTifaOutput(52), metadata: FAKE_AI_META };
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.status, 500);
    assert.equal(aiCalled, false);
  });

  await test("27. Route POST /api/ai/tifa meneruskan partialPersist & cleanupWarning secara konsisten", async () => {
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
    const tifaRoutePartial = loadTsModule(
      path.join(SRC_ROOT, "app/api/ai/tifa/route.ts"),
      {
        "next/server": nextMock,
        "@/lib/auth": {
          SESSION_COOKIE_NAME: "curiohouse_session",
          verifySessionToken: async () => true,
        },
        "@/lib/ai/rate-limit": {
          deriveAiRateLimitKey: () => "ceo-ai:partial-test",
          consumeAiRateLimit: () => ({
            allowed: true,
            limit: 10,
            remaining: 9,
            retryAfterSeconds: 0,
            resetAt: 0,
          }),
        },
        "@/lib/supabase/server": {
          getSupabaseEnvStatus: () => ({ hasUrl: true, hasServerSecretKey: true }),
        },
        "@/lib/ai/agents/tifa": {
          parseTifaRequestPayload,
          runTifaScriptwriter: async () => ({
            ok: false,
            status: 500,
            error:
              "Naskah berhasil disimpan ke episode, tetapi gagal memperbarui status ide di ideas_ledger.",
            partialPersist: {
              episodeSaved: true,
              ideaStatusUpdated: false,
              agentStateSynced: false,
            },
            cleanupWarning: "Pelepasan lock status Tifa di database gagal.",
            aiMetadata: FAKE_AI_META,
          }),
        },
      }
    );

    const res = await tifaRoutePartial.POST({
      cookies: {
        get: (n) => (n === "curiohouse_session" ? { value: "valid-tok" } : undefined),
      },
      json: async () => ({ episodeId: EPISODE_ID, ideaId: IDEA_ID }),
    });

    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.deepEqual(body.partialPersist, {
      episodeSaved: true,
      ideaStatusUpdated: false,
      agentStateSynced: false,
    });
    assert.equal(
      body.cleanupWarning,
      "Pelepasan lock status Tifa di database gagal."
    );
  });

  // =========================================================================
  // Increment 3.6M-C2 — Persistent Dialogue Handoff Tests
  // =========================================================================
  const { buildValidatedDomainPayload } = loadTsModule(
    path.join(SRC_ROOT, "lib/ai/domain-payload.ts")
  );

  const DISTRIKLOL_HANDOFF_SCRIPT =
    "[00:00 - 00:04] Narator: Di distrik ini ada aturan baru soal galon kosong yang bikin heboh warga.\n" +
    "[00:04 - 00:09] Pak Kumis: Kiko, galon kamu belum dicap stempel RT, langsung bayar denda sekarang!\n" +
    "[00:09 - 00:14] Kiko: Lah Pak Kumis, ini galon baru saya beli dari warung depan, masa kena denda juga?\n" +
    "[00:14 - 00:18] Bara: Waduh, aku pura-pura tidak lihat saja deh sebelum ikut ditagih juga.";

  const DISTRIKLOL_HANDOFF_TURNS = [
    {
      speaker: "narrator",
      text: "Di distrik ini ada aturan baru soal galon kosong yang bikin heboh warga.",
    },
    {
      speaker: "pak_kumis",
      text: "Kiko, galon kamu belum dicap stempel RT, langsung bayar denda sekarang!",
    },
    {
      speaker: "kiko",
      text: "Lah Pak Kumis, ini galon baru saya beli dari warung depan, masa kena denda juga?",
    },
    {
      speaker: "bara",
      text: "Waduh, aku pura-pura tidak lihat saja deh sebelum ikut ditagih juga.",
    },
  ];

  const VALID_HOOKS = [
    {
      label: "A",
      text: "Aturan galon kosong di distrik bikin warga panik mendadak!",
      score: 91,
      rationale: "Langsung buka konflik lokal yang absurd.",
      isWinner: true,
    },
    {
      label: "B",
      text: "Kenapa galon air di pos satpam harus pakai stempel resmi?",
      score: 82,
      rationale: "Pemicu rasa penasaran yang jelas.",
      isWinner: false,
    },
    {
      label: "C",
      text: "Pak Kumis bikin aturan baru yang bikin Kiko melongo.",
      score: 79,
      rationale: "Fokus ke dinamika karakter utama.",
      isWinner: false,
    },
  ];

  await test("Increment 3.6M-C2: Direct Tifa Distriklol persists dialogue_turns_json atomically with selected_script", async () => {
    const { client, db } = createMockSupabase({
      episodes: [
        {
          id: EPISODE_ID,
          channel_id: CHANNEL_ID,
          episode_number: 9003,
          status: "researching",
          hooks_json: [],
          selected_script: null,
          dialogue_turns_json: null,
          hook_score: 0,
          hype_score: 0,
        },
      ],
      ideas_ledger: [
        {
          id: IDEA_ID,
          channel_id: CHANNEL_ID,
          title: "Aturan Stempel Galon Pos Satpam",
          summary: "Pak Kumis mewajibkan stempel RT untuk setiap galon yang lewat pos.",
          status: "new",
        },
      ],
    });

    const result = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate({
            hooks: VALID_HOOKS,
            selectedHookLabel: "A",
            hookScore: 91,
            hypeScore: 88,
            estimatedDurationSec: 50,
            fullScript: DISTRIKLOL_HANDOFF_SCRIPT,
            dialogueTurns: DISTRIKLOL_HANDOFF_TURNS,
          });
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(result.ok, true);
    const savedEp = db.episodes[0];
    assert.equal(savedEp.selected_script, DISTRIKLOL_HANDOFF_SCRIPT);
    assert.deepEqual(savedEp.dialogue_turns_json, DISTRIKLOL_HANDOFF_TURNS);
  });

  await test("Increment 3.6M-C2: Direct Tifa LunaVault persists dialogue_turns_json as null", async () => {
    const lunaChannelId = "44444444-4444-4444-8444-444444444444";
    const lunaScript =
      "Di arsip lama tahun 1974, ditemukan catatan rekaman radio yang tidak pernah disiarkan ke publik. " +
      "Dokumen itu mencatat koordinat stasiun pemancar di tengah hutan yang hilang dari peta resmi dua minggu kemudian. " +
      "Hingga hari ini, tidak satu pun saksi yang berani membuka identitas pengirim sinyal misterius tersebut.";
    const { client, db } = createMockSupabase({
      channels: [
        {
          id: lunaChannelId,
          slug: "lunavault",
          name: "LunaVault",
          style_type: "documentary_collage",
          tone_prompt: "Misteri arsip dokumenter Bahasa Indonesia yang tenang dan investigatif.",
          voice_id: "id-ID-ArdiNeural",
          character_manifest_json: { characters: ["Sang Arsiparis"] },
        },
      ],
      episodes: [
        {
          id: EPISODE_ID,
          channel_id: lunaChannelId,
          episode_number: 201,
          status: "researching",
          hooks_json: [],
          selected_script: null,
          dialogue_turns_json: null,
          hook_score: 0,
          hype_score: 0,
        },
      ],
      ideas_ledger: [
        {
          id: IDEA_ID,
          channel_id: lunaChannelId,
          title: "Rekaman Radio Arsip 1974",
          summary: "Sinyal aneh tercatat pada log pemancar stasiun tua.",
          status: "new",
        },
      ],
    });

    const result = await runTifaScriptwriter(
      { episodeId: EPISODE_ID, ideaId: IDEA_ID },
      {
        supabase: client,
        fetchSnapshot: async () => FAKE_SNAPSHOT,
        generateJson: async ({ validate }) => {
          const v = validate({
            hooks: VALID_HOOKS,
            selectedHookLabel: "A",
            hookScore: 89,
            hypeScore: 85,
            estimatedDurationSec: 52,
            fullScript: lunaScript,
          });
          assert.equal(v.valid, true);
          return { ok: true, data: v.value, metadata: FAKE_AI_META };
        },
      }
    );

    assert.equal(result.ok, true);
    const savedEp = db.episodes[0];
    assert.equal(savedEp.selected_script, lunaScript);
    assert.equal(savedEp.dialogue_turns_json, null);
  });

  await test("Increment 3.6M-C2: domain-payload includes dialogue_turns_json for Tifa Distriklol", async () => {
    const res = buildValidatedDomainPayload(
      "tifa",
      {
        hooks: VALID_HOOKS,
        selectedHookLabel: "A",
        hookScore: 91,
        hypeScore: 88,
        estimatedDurationSec: 50,
        fullScript: DISTRIKLOL_HANDOFF_SCRIPT,
        dialogueTurns: DISTRIKLOL_HANDOFF_TURNS,
      },
      {
        agent_id: "tifa",
        domain_context: {
          channel_slug: "distriklol",
          idea_id: IDEA_ID,
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.domainPayload.selected_script, DISTRIKLOL_HANDOFF_SCRIPT);
    assert.deepEqual(
      res.domainPayload.dialogue_turns_json,
      DISTRIKLOL_HANDOFF_TURNS
    );
  });

  await test("Increment 3.6M-C2: domain-payload omits dialogue_turns_json for Tifa LunaVault", async () => {
    const lunaScript =
      "Di ruang arsip gelap, satu gulungan pita magnetik menyimpan koordinat yang dihapus dari peta resmi.";
    const res = buildValidatedDomainPayload(
      "tifa",
      {
        hooks: VALID_HOOKS,
        selectedHookLabel: "A",
        hookScore: 87,
        hypeScore: 84,
        estimatedDurationSec: 52,
        fullScript: lunaScript,
      },
      {
        agent_id: "tifa",
        domain_context: {
          channel_slug: "lunavault",
          idea_id: IDEA_ID,
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.domainPayload.selected_script, lunaScript);
    assert.equal("dialogue_turns_json" in res.domainPayload, false);
  });

  await test("Increment 3.6M-C2: domain-payload stays backward compatible for legacy Distriklol Tifa without dialogueTurns", async () => {
    const res = buildValidatedDomainPayload(
      "tifa",
      {
        hooks: VALID_HOOKS,
        selectedHookLabel: "A",
        hookScore: 91,
        hypeScore: 88,
        estimatedDurationSec: 50,
        fullScript: DISTRIKLOL_HANDOFF_SCRIPT,
      },
      {
        agent_id: "tifa",
        domain_context: {
          channel_slug: "distriklol",
          idea_id: IDEA_ID,
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.domainPayload.selected_script, DISTRIKLOL_HANDOFF_SCRIPT);
    assert.equal("dialogue_turns_json" in res.domainPayload, false);
  });

  await test("Increment 3.6M-C2: domain-payload rejects Distriklol Tifa with inconsistent dialogueTurns", async () => {
    const res = buildValidatedDomainPayload(
      "tifa",
      {
        hooks: VALID_HOOKS,
        selectedHookLabel: "A",
        hookScore: 91,
        hypeScore: 88,
        estimatedDurationSec: 50,
        fullScript: DISTRIKLOL_HANDOFF_SCRIPT,
        dialogueTurns: [
          {
            speaker: "kiko",
            text: "Kalimat fiktif yang tidak pernah ada di dalam naskah utama.",
          },
        ],
      },
      {
        agent_id: "tifa",
        domain_context: {
          channel_slug: "distriklol",
          idea_id: IDEA_ID,
        },
      }
    );

    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
    assert.equal(res.code, "VALIDATION_FAILED");
  });

  const passed = results.filter((r) => r.ok).length;
  console.log(
    `\nSUMMARY: ${passed}/${results.length} Nolan & Tifa unit tests passed.`
  );
}

run();
