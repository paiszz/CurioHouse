/**
 * Milestone 3.5C Step 3B — Offline Integration Tests for:
 * A. Immutable Snapshot Builder (`web/src/lib/ai/snapshot-builder.ts`)
 * B. CEO AI Text Enqueue (`POST /api/worker/ai-text/enqueue`)
 * C. Atomic Complete (`POST /api/worker/ai-text/complete`)
 * D. Worker Presence (`POST /api/worker/presence`)
 * E. CEO Clear Quarantine (`POST /api/studio/quarantine/clear`)
 *
 * 100% offline: runs real production TypeScript modules with mocked Supabase
 * client, verifying auth boundaries, SSOT prompts, immutability, zero direct
 * domain writes on complete, fencing/quarantine conflicts, and no secret leakage.
 *
 * Run from `web/`:
 *   node tests/ai-text-step3b-integration.test.mjs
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

class MockNextResponse {
  constructor(body, init = {}) {
    this.status = init.status ?? 200;
    this.headers = new Headers(init.headers ?? {});
    this._body = body;
  }

  async json() {
    return this._body;
  }

  static json(body, init = {}) {
    return new MockNextResponse(body, init);
  }

  static next() {
    return new MockNextResponse(null, { status: 200 });
  }

  static redirect(url) {
    return new MockNextResponse(null, {
      status: 307,
      headers: { location: String(url) },
    });
  }
}

const nextServerMock = { NextResponse: MockNextResponse };

function loadTsModule(filePath, overrides = {}, cache = new Map()) {
  const abs = path.resolve(filePath);
  if (cache.has(abs)) return cache.get(abs).exports;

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
  cache.set(abs, mod);

  const localRequire = (specifier) => {
    if (specifier in overrides) return overrides[specifier];
    if (specifier === "server-only") return {};
    if (specifier.startsWith("@/")) {
      const base = path.join(SRC_ROOT, specifier.slice(2));
      const target = fs.existsSync(`${base}.ts`)
        ? `${base}.ts`
        : path.join(base, "index.ts");
      return loadTsModule(target, overrides, cache);
    }
    return require(specifier);
  };

  const fn = new Function("require", "module", "exports", outputText);
  fn(localRequire, mod, mod.exports);
  return mod.exports;
}

const WORKER_TOKEN = "curiohouse_worker_step3b_secret_0123456789abcdef";
const CEO_SECRET = "curiohouse_ceo_session_secret_step3b_0123456789";
const CHANNEL_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EPISODE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const IDEA_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const JOB_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const QUARANTINE_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const DISTRIKLOL_CHANNEL = {
  id: CHANNEL_ID,
  slug: "distriklol",
  name: "Distriklol",
  style_type: "hybrid_25d",
  tone_prompt: "Komedi absurd Indonesia, tempo cepat",
  voice_id: "id-ID-ArdiNeural",
  character_manifest_json: {
    characters: [{ name: "Kiko" }, { name: "Bara" }, { name: "Pak Kumis" }],
    locations: ["Warung", "Pos Ronda"],
  },
};

const LUNAVAULT_CHANNEL = {
  id: CHANNEL_ID,
  slug: "lunavault",
  name: "LunaVault",
  style_type: "documentary_collage",
  tone_prompt: "Misteri arsip gelap, atmosfer investigatif",
  voice_id: "id-ID-ArdiNeural",
  character_manifest_json: {
    characters: [{ name: "Sang Arsiparis" }],
    locations: ["Ruang Arsip"],
  },
};

function makeRequest(pathname, body, { authorization, sessionCookie, contentType = "application/json", contentLength } = {}) {
  const headers = new Headers();
  if (authorization !== undefined) headers.set("authorization", authorization);
  if (contentType !== null) headers.set("content-type", contentType);
  if (contentLength !== undefined) headers.set("content-length", String(contentLength));

  const rawText = typeof body === "string" ? body : JSON.stringify(body);
  return {
    url: `https://studio.example.test${pathname}`,
    nextUrl: new URL(`https://studio.example.test${pathname}`),
    headers,
    cookies: {
      get: (name) =>
        name === "curiohouse_session" && sessionCookie
          ? { name, value: sessionCookie }
          : undefined,
    },
    text: async () => rawText,
    json: async () => JSON.parse(rawText),
  };
}

function makeChainableQuery(rowsOrSingle, error = null) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    order: () => chain,
    limit: async () => ({
      data: Array.isArray(rowsOrSingle) ? rowsOrSingle : rowsOrSingle ? [rowsOrSingle] : [],
      error,
    }),
    maybeSingle: async () => ({
      data: Array.isArray(rowsOrSingle) ? rowsOrSingle[0] ?? null : rowsOrSingle,
      error,
    }),
  };
  return chain;
}

function makeStep3bHarness({
  episode = {
    id: EPISODE_ID,
    channel_id: CHANNEL_ID,
    episode_number: 42,
    title: "Misteri Sandal Hilang",
    status: "draft",
    selected_script: "Ini naskah final komedi absurd Kiko dan Bara di pos ronda.",
    storyboard_json: [{ durationSec: 2 }, { durationSec: 3 }],
  },
  channel = DISTRIKLOL_CHANNEL,
  ideas = [
    {
      id: IDEA_ID,
      title: "Ide Lama 1",
      summary: "Ringkasan ide lama",
      source_url: null,
    },
  ],
  workerJob = null,
  rpcImpl = async () => ({ data: { ok: true }, error: null }),
  hasDbEnv = true,
} = {}) {
  const rpcCalls = [];
  const forbiddenWriteCalls = [];

  const mockSupabaseServer = {
    getSupabaseEnvStatus: () => ({
      hasUrl: hasDbEnv,
      hasAnonKey: hasDbEnv,
      hasServerSecretKey: hasDbEnv,
      secretKeySource: hasDbEnv ? "SUPABASE_SECRET_KEY" : "none",
    }),
    createSupabaseAdminClient: () => ({
      from: (table) => {
        let base;
        if (table === "episodes") base = makeChainableQuery(episode);
        else if (table === "channels") base = makeChainableQuery(channel);
        else if (table === "ideas_ledger") base = makeChainableQuery(ideas);
        else if (table === "worker_jobs") base = makeChainableQuery(workerJob);
        else base = makeChainableQuery(null);

        // Trap any direct write method so tests prove ZERO direct writes occur
        for (const method of ["insert", "update", "upsert", "delete"]) {
          base[method] = (...args) => {
            forbiddenWriteCalls.push({ table, method, args });
            throw new Error(`FORBIDDEN_DIRECT_WRITE:${table}.${method}`);
          };
        }
        return base;
      },
      rpc: async (fnName, params) => {
        rpcCalls.push({ fnName, params });
        return rpcImpl(fnName, params);
      },
    }),
  };

  const overrides = {
    "next/server": nextServerMock,
    "@/lib/supabase/server": mockSupabaseServer,
  };
  const cache = new Map();

  return {
    rpcCalls,
    forbiddenWriteCalls,
    auth: loadTsModule(path.join(SRC_ROOT, "lib/auth.ts"), overrides, cache),
    proxyMod: loadTsModule(path.join(SRC_ROOT, "proxy.ts"), overrides, cache),
    snapshotBuilder: loadTsModule(
      path.join(SRC_ROOT, "lib/ai/snapshot-builder.ts"),
      overrides,
      cache
    ),
    enqueueRoute: loadTsModule(
      path.join(SRC_ROOT, "app/api/worker/ai-text/enqueue/route.ts"),
      overrides,
      cache
    ),
    completeRoute: loadTsModule(
      path.join(SRC_ROOT, "app/api/worker/ai-text/complete/route.ts"),
      overrides,
      cache
    ),
    presenceRoute: loadTsModule(
      path.join(SRC_ROOT, "app/api/worker/presence/route.ts"),
      overrides,
      cache
    ),
    clearQuarantineRoute: loadTsModule(
      path.join(SRC_ROOT, "app/api/studio/quarantine/clear/route.ts"),
      overrides,
      cache
    ),
  };
}

async function withEnv(vars, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function run() {
  const results = [];
  async function test(name, fn) {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`PASS  ${name}`);
    } catch (err) {
      results.push({ name, ok: false, err });
      console.error(`FAIL  ${name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }

  // -------------------------------------------------------------------------
  // A. Snapshot Builder Tests
  // -------------------------------------------------------------------------
  await test("A1. snapshot-builder: builds immutable SSOT snapshots for Nolan, Tifa, Rohan, Evelyn with model=DEFAULT and zero secrets", async () => {
    const h = makeStep3bHarness();
    const { buildAiTextConfigSnapshot } = h.snapshotBuilder;
    const dna = {
      slug: "distriklol",
      name: "Distriklol",
      styleType: "hybrid_25d",
      tonePrompt: "Komedi absurd Indonesia",
      voiceId: "id-ID-ArdiNeural",
      characterManifest: { characters: [{ name: "Kiko" }, { name: "Bara" }] },
    };

    const existingHistory = [{ title: "Ide Lama" }];
    const nolanSnap = buildAiTextConfigSnapshot({
      agentId: "nolan",
      channelId: CHANNEL_ID,
      input: { channelDna: dna, existingIdeaHistory: existingHistory },
    });
    assert.equal(nolanSnap.agent_id, "nolan");
    assert.equal(nolanSnap.model, "DEFAULT");
    assert.equal(nolanSnap.snapshot_version, 1);
    assert.ok(nolanSnap.system_prompt.includes("Nolan"));
    assert.ok(nolanSnap.user_prompt.includes("Distriklol"));
    assert.equal(nolanSnap.prompt, `${nolanSnap.system_prompt}\n\n${nolanSnap.user_prompt}`);
    assert.equal(nolanSnap.validation_options.hasProvidedSource, false);
    assert.deepEqual(nolanSnap.validation_options.existingIdeaTitles, ["Ide Lama"]);

    // Verify immutability: mutating caller input or attempting direct mutation fails
    existingHistory.push({ title: "Mutated" });
    assert.deepEqual(nolanSnap.validation_options.existingIdeaTitles, ["Ide Lama"]);
    assert.throws(() => {
      nolanSnap.model = "gemini-2.5-pro";
    }, TypeError);

    const tifaSnap = buildAiTextConfigSnapshot({
      agentId: "tifa",
      channelId: CHANNEL_ID,
      ideaId: IDEA_ID,
      input: {
        channelDna: dna,
        selectedIdea: { title: "Sandal Hilang", summary: "Kiko kehilangan sandal" },
      },
    });
    assert.equal(tifaSnap.model, "DEFAULT");
    assert.equal(tifaSnap.domain_context.idea_id, IDEA_ID);
    assert.ok(tifaSnap.system_prompt.includes("Tifa"));

    const rohanSnap = buildAiTextConfigSnapshot({
      agentId: "rohan",
      channelId: CHANNEL_ID,
      input: {
        channelDna: dna,
        finalScript: "Naskah lengkap Kiko di warung.",
        availableAssets: { characters: ["Kiko", "Bara"] },
      },
    });
    assert.equal(rohanSnap.model, "DEFAULT");
    assert.ok(rohanSnap.system_prompt.includes("cameraPlan"));
    assert.deepEqual(rohanSnap.validation_options.allowedCharacters, ["Kiko", "Bara"]);

    const evelynSnap = buildAiTextConfigSnapshot({
      agentId: "evelyn",
      channelId: CHANNEL_ID,
      input: {
        channelDna: dna,
        finalScript: "Naskah lengkap Kiko di warung.",
        episodeInfo: { episodeCode: "EP #42", episodeTitle: "Sandal Hilang" },
      },
    });
    assert.equal(evelynSnap.model, "DEFAULT");
    assert.ok(evelynSnap.system_prompt.includes("Evelyn"));

    // Verify no secret strings leak into any snapshot
    const combined = JSON.stringify([nolanSnap, tifaSnap, rohanSnap, evelynSnap]);
    assert.equal(combined.includes(WORKER_TOKEN), false);
    assert.equal(combined.includes(CEO_SECRET), false);
  });

  await test("A2. snapshot-builder: fails closed on invalid input or unknown channel slug", async () => {
    const h = makeStep3bHarness();
    const { buildAiTextConfigSnapshot, SnapshotBuilderError } = h.snapshotBuilder;
    assert.throws(
      () =>
        buildAiTextConfigSnapshot({
          agentId: "rohan",
          channelId: CHANNEL_ID,
          input: {
            channelDna: {
              slug: "distriklol",
              name: "Distriklol",
              styleType: "hybrid_25d",
              tonePrompt: "Komedi",
              voiceId: "id-ID-ArdiNeural",
              characterManifest: {},
            },
            finalScript: "Script ok",
            availableAssets: { characters: [] },
          },
        }),
      (err) => err instanceof SnapshotBuilderError
    );
  });

  // -------------------------------------------------------------------------
  // B. CEO Enqueue Route Tests (`POST /api/worker/ai-text/enqueue`)
  // -------------------------------------------------------------------------
  await test("B1. enqueue: requires CEO cookie (rejects unauthenticated & Worker Bearer token with 401)", async () => {
    await withEnv({ WORKER_API_TOKEN: WORKER_TOKEN, CEO_SESSION_SECRET: CEO_SECRET }, async () => {
      const h = makeStep3bHarness();

      // Proxy boundary check: /api/worker/ai-text/enqueue is NOT a Worker Bearer route
      const proxyRes = await h.proxyMod.proxy(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "nolan" },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(proxyRes.status, 401);

      // Route handler independent check: rejects Bearer token without CEO cookie
      const resBearer = await h.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "nolan" },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resBearer.status, 401);
      assert.equal(resBearer.headers.get("cache-control"), "no-store, no-cache, must-revalidate");
      assert.equal(h.rpcCalls.length, 0);
    });
  });

  await test("B2. enqueue: rejects client-supplied snapshot/prompt/model/fencing_token and invalid agent status", async () => {
    await withEnv({ CEO_SESSION_SECRET: CEO_SECRET }, async () => {
      const h = makeStep3bHarness();
      const ceoCookie = await h.auth.createSessionToken();

      for (const forbidden of [
        { config_snapshot: { prompt: "injected" } },
        { prompt: "injected" },
        { model: "gpt-4o" },
        { fencing_token: 99 },
      ]) {
        const res = await h.enqueueRoute.POST(
          makeRequest(
            "/api/worker/ai-text/enqueue",
            { episode_id: EPISODE_ID, agent_id: "nolan", ...forbidden },
            { sessionCookie: ceoCookie }
          )
        );
        assert.equal(res.status, 400);
        assert.equal((await res.json()).code, "BAD_REQUEST");
      }

      // Rohan on `draft` episode -> 409 CONFLICT_INVALID_AI_TEXT_STATUS
      const resBadStatus = await h.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "rohan" },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resBadStatus.status, 409);
      assert.equal((await resBadStatus.json()).code, "CONFLICT_INVALID_AI_TEXT_STATUS");
      assert.equal(h.rpcCalls.length, 0);
    });
  });

  await test("B3. enqueue: valid CEO request builds SSOT snapshot (model=DEFAULT) and calls worker_enqueue_job, maps duplicate conflict (409)", async () => {
    await withEnv({ CEO_SESSION_SECRET: CEO_SECRET }, async () => {
      const h = makeStep3bHarness({
        rpcImpl: async (_fn, params) => ({
          data: {
            job_id: JOB_ID,
            episode_id: params.p_episode_id,
            job_type: params.p_job_type,
            status: "queued",
          },
          error: null,
        }),
      });
      const ceoCookie = await h.auth.createSessionToken();

      const res = await h.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "nolan", topic: "Sandal Hilang" },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(res.status, 201);
      assert.equal(res.headers.get("cache-control"), "no-store, no-cache, must-revalidate");
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.job_id, JOB_ID);
      assert.equal(body.model, "DEFAULT");
      assert.equal(h.rpcCalls.length, 1);
      assert.equal(h.rpcCalls[0].fnName, "worker_enqueue_job");
      assert.equal(h.rpcCalls[0].params.p_job_type, "ai_text");
      assert.equal(h.rpcCalls[0].params.p_payload_json.agent_id, "nolan");
      assert.equal(h.rpcCalls[0].params.p_payload_json.config_snapshot.model, "DEFAULT");
      assert.ok(h.rpcCalls[0].params.p_payload_json.config_snapshot.prompt.includes("Sandal Hilang"));

      // Duplicate active job conflict from RPC -> 409 CONFLICT_DUPLICATE_ACTIVE_JOB
      const hDup = makeStep3bHarness({
        rpcImpl: async () => ({
          data: null,
          error: { code: "P0409", message: "CONFLICT_DUPLICATE_ACTIVE_JOB" },
        }),
      });
      const resDup = await hDup.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "nolan" },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resDup.status, 409);
      assert.equal((await resDup.json()).code, "CONFLICT_DUPLICATE_ACTIVE_JOB");
    });
  });

  await test("B4. enqueue (F-3B-05): Tifa valid/not-found/cross-channel idea, Rohan empty script & props_or_locations sanitization, Evelyn valid, 429 rate-limit, 415 missing Content-Type, 500 non-object RPC", async () => {
    await withEnv({ CEO_SESSION_SECRET: CEO_SECRET }, async () => {
      // Tifa valid idea_id (status: new)
      const hTifaOk = makeStep3bHarness({
        episode: {
          id: EPISODE_ID,
          channel_id: CHANNEL_ID,
          episode_number: 42,
          status: "researching",
          selected_script: "",
          storyboard_json: null,
        },
        ideas: [
          {
            id: IDEA_ID,
            channel_id: CHANNEL_ID,
            title: "Sandal Hilang",
            summary: "Premis komedi",
            source_url: null,
            status: "new",
          },
        ],
        rpcImpl: async (_fn, params) => ({
          data: { job_id: JOB_ID, episode_id: params.p_episode_id, status: "queued" },
          error: null,
        }),
      });
      const ceoCookie = await hTifaOk.auth.createSessionToken();
      const resTifaOk = await hTifaOk.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "tifa", idea_id: IDEA_ID },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resTifaOk.status, 201);
      assert.equal(
        hTifaOk.rpcCalls[0].params.p_payload_json.config_snapshot.domain_context.idea_id,
        IDEA_ID
      );

      // Tifa valid idea_id (status: selected) -> 201
      const hTifaSelected = makeStep3bHarness({
        episode: {
          id: EPISODE_ID,
          channel_id: CHANNEL_ID,
          episode_number: 42,
          status: "revision_requested",
          selected_script: "",
          storyboard_json: null,
        },
        ideas: [
          {
            id: IDEA_ID,
            channel_id: CHANNEL_ID,
            title: "Sandal Hilang",
            summary: "Premis komedi revisi",
            source_url: null,
            status: "selected",
          },
        ],
        rpcImpl: async (_fn, params) => ({
          data: { job_id: JOB_ID, episode_id: params.p_episode_id, status: "queued" },
          error: null,
        }),
      });
      const resTifaSelected = await hTifaSelected.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "tifa", idea_id: IDEA_ID },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resTifaSelected.status, 201);
      assert.equal(
        hTifaSelected.rpcCalls[0].params.p_payload_json.config_snapshot.domain_context.idea_id,
        IDEA_ID
      );

      // Tifa ineligible idea_id (status: used & rejected) -> 409 CONFLICT_INVALID_IDEA_STATUS
      for (const ineligibleStatus of ["used", "rejected"]) {
        const hTifaIneligible = makeStep3bHarness({
          episode: {
            id: EPISODE_ID,
            channel_id: CHANNEL_ID,
            episode_number: 42,
            status: "researching",
            selected_script: "",
            storyboard_json: null,
          },
          ideas: [
            {
              id: IDEA_ID,
              channel_id: CHANNEL_ID,
              title: "Ide Lama",
              summary: "Sudah tidak eligible",
              source_url: null,
              status: ineligibleStatus,
            },
          ],
        });
        const resTifaIneligible = await hTifaIneligible.enqueueRoute.POST(
          makeRequest(
            "/api/worker/ai-text/enqueue",
            { episode_id: EPISODE_ID, agent_id: "tifa", idea_id: IDEA_ID },
            { sessionCookie: ceoCookie }
          )
        );
        assert.equal(
          resTifaIneligible.status,
          409,
          `Tifa idea with status '${ineligibleStatus}' must be rejected with 409`
        );
        const ineligibleBody = await resTifaIneligible.json();
        assert.equal(ineligibleBody.code, "CONFLICT");
        assert.equal(hTifaIneligible.rpcCalls.length, 0);
      }

      // Tifa idea not found & cross-channel idea (filtered out by .eq("channel_id", channel.id)) -> 404
      const hTifaMissing = makeStep3bHarness({
        episode: {
          id: EPISODE_ID,
          channel_id: CHANNEL_ID,
          episode_number: 42,
          status: "researching",
          selected_script: "",
          storyboard_json: null,
        },
        ideas: [],
      });
      const resTifaNotFound = await hTifaMissing.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "tifa", idea_id: IDEA_ID },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resTifaNotFound.status, 404);

      // Explicit cross-channel check via filtered ideas_ledger mock
      const OTHER_CHANNEL_ID = "99999999-9999-4999-8999-999999999999";
      const hTifaCross = makeStep3bHarness({
        episode: {
          id: EPISODE_ID,
          channel_id: CHANNEL_ID,
          episode_number: 42,
          status: "researching",
          selected_script: "",
          storyboard_json: null,
        },
        ideas: [],
      });
      // Confirm DB query returns null when idea belongs to another channel -> 404
      const resTifaCross = await hTifaCross.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "tifa", idea_id: OTHER_CHANNEL_ID },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resTifaCross.status, 404);

      // Rohan empty selected_script -> 409
      const hRohanEmpty = makeStep3bHarness({
        episode: {
          id: EPISODE_ID,
          channel_id: CHANNEL_ID,
          episode_number: 42,
          status: "scripting",
          selected_script: "   ",
          storyboard_json: null,
        },
      });
      const resRohanEmpty = await hRohanEmpty.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "rohan" },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resRohanEmpty.status, 409);

      // Rohan props_or_locations rejects empty, >120, CR/LF, NUL, non-string (F-3B-04)
      const hRohanProps = makeStep3bHarness({
        episode: {
          id: EPISODE_ID,
          channel_id: CHANNEL_ID,
          episode_number: 42,
          status: "scripting",
          selected_script: "Naskah lengkap Kiko di warung.",
          storyboard_json: null,
        },
        rpcImpl: async () => ({ data: { job_id: JOB_ID, status: "queued" }, error: null }),
      });
      for (const badProps of [
        [""],
        ["a".repeat(121)],
        ["Warung\nInjected"],
        ["Warung\r\nInjected"],
        ["Warung\0Null"],
        [123],
      ]) {
        const resBadProp = await hRohanProps.enqueueRoute.POST(
          makeRequest(
            "/api/worker/ai-text/enqueue",
            { episode_id: EPISODE_ID, agent_id: "rohan", props_or_locations: badProps },
            { sessionCookie: ceoCookie }
          )
        );
        assert.equal(resBadProp.status, 400);
      }

      // Evelyn valid -> 201
      const hEvelyn = makeStep3bHarness({
        episode: {
          id: EPISODE_ID,
          channel_id: CHANNEL_ID,
          episode_number: 42,
          status: "script_approved",
          selected_script: "Naskah lengkap untuk Evelyn.",
          storyboard_json: [{ durationSec: 2 }, { durationSec: 3 }],
        },
        rpcImpl: async () => ({ data: { job_id: JOB_ID, status: "queued" }, error: null }),
      });
      const resEvelyn = await hEvelyn.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "evelyn" },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resEvelyn.status, 201);
      assert.equal((await resEvelyn.json()).agent_id, "evelyn");

      // Missing Content-Type -> 415 (F-3B-03)
      const resNoCt = await hEvelyn.enqueueRoute.POST(
        makeRequest(
          "/api/worker/ai-text/enqueue",
          { episode_id: EPISODE_ID, agent_id: "evelyn" },
          { sessionCookie: ceoCookie, contentType: null }
        )
      );
      assert.equal(resNoCt.status, 415);
      assert.equal((await resNoCt.json()).code, "UNSUPPORTED_MEDIA_TYPE");

      // Non-object / null RPC return -> 500 INTERNAL_ERROR (F-3B-01)
      for (const badData of [null, "ok", [], 42]) {
        const hNullRpc = makeStep3bHarness({
          rpcImpl: async () => ({ data: badData, error: null }),
        });
        const res500 = await hNullRpc.enqueueRoute.POST(
          makeRequest(
            "/api/worker/ai-text/enqueue",
            { episode_id: EPISODE_ID, agent_id: "nolan" },
            { sessionCookie: ceoCookie }
          )
        );
        assert.equal(res500.status, 500);
        assert.equal((await res500.json()).code, "INTERNAL_ERROR");
      }

      // Rate limit 429 on enqueue (fresh isolated module instance)
      const hRate = makeStep3bHarness({
        rpcImpl: async () => ({ data: { job_id: JOB_ID, status: "queued" }, error: null }),
      });
      const rateCookie = await hRate.auth.createSessionToken();
      let got429 = false;
      for (let i = 0; i < 12; i += 1) {
        const r = await hRate.enqueueRoute.POST(
          makeRequest(
            "/api/worker/ai-text/enqueue",
            { episode_id: EPISODE_ID, agent_id: "nolan" },
            { sessionCookie: rateCookie }
          )
        );
        if (r.status === 429) {
          got429 = true;
          assert.equal((await r.json()).code, "RATE_LIMITED");
          assert.ok(r.headers.get("retry-after"));
          break;
        }
      }
      assert.equal(got429, true);
    });
  });

  // -------------------------------------------------------------------------
  // C. Atomic Complete Tests (`POST /api/worker/ai-text/complete`)
  // -------------------------------------------------------------------------
  await test("C1. complete: requires Worker Bearer token, enforces process_confirmed_stopped=true, rejects invalid output & cross-agent spoofing with ZERO direct writes", async () => {
    await withEnv({ WORKER_API_TOKEN: WORKER_TOKEN, CEO_SESSION_SECRET: CEO_SECRET }, async () => {
      const h = makeStep3bHarness({
        workerJob: {
          id: JOB_ID,
          job_type: "ai_text",
          payload_json: { agent_id: "tifa" },
          config_snapshot_json: {
            agent_id: "tifa",
            channel_slug: "distriklol",
            validation_options: { targetDurationSec: { min: 45, max: 60 } },
            domain_context: { channel_id: CHANNEL_ID, idea_id: IDEA_ID },
          },
        },
      });
      const ceoCookie = await h.auth.createSessionToken();

      // CEO cookie cannot call Worker complete route
      const resCeo = await h.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "w1",
            fencing_token: 3,
            result_json: {},
            process_confirmed_stopped: true,
          },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resCeo.status, 401);

      // process_confirmed_stopped = false -> 409
      const resUnstopped = await h.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "w1",
            fencing_token: 3,
            result_json: {},
            process_confirmed_stopped: false,
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resUnstopped.status, 409);
      assert.equal((await resUnstopped.json()).code, "CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED");

      // Cross-agent spoofing -> 400 VALIDATION_FAILED
      const resSpoof = await h.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "w1",
            fencing_token: 3,
            result_json: { agent_id: "nolan", output: { ideas: [] } },
            process_confirmed_stopped: true,
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resSpoof.status, 400);
      assert.equal((await resSpoof.json()).code, "VALIDATION_FAILED");

      // Wrong Content-Type -> 415
      const res415 = await h.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          { job_id: JOB_ID },
          { authorization: `Bearer ${WORKER_TOKEN}`, contentType: "text/plain" }
        )
      );
      assert.equal(res415.status, 415);

      // Oversized payload -> 413
      const res413 = await h.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          { job_id: JOB_ID },
          { authorization: `Bearer ${WORKER_TOKEN}`, contentLength: 300 * 1024 }
        )
      );
      assert.equal(res413.status, 413);

      assert.equal(h.rpcCalls.length, 0);
      assert.equal(h.forbiddenWriteCalls.length, 0);
    });
  });

  await test("C2. complete: validates & maps Tifa, Rohan (cameraPlan sanitize/strip), and Evelyn into worker_complete_ai_text_job_atomic with ZERO direct writes", async () => {
    await withEnv({ WORKER_API_TOKEN: WORKER_TOKEN }, async () => {
      // Tifa valid
      const hTifa = makeStep3bHarness({
        workerJob: {
          id: JOB_ID,
          job_type: "ai_text",
          payload_json: { agent_id: "tifa" },
          config_snapshot_json: {
            agent_id: "tifa",
            channel_slug: "distriklol",
            validation_options: { targetDurationSec: { min: 45, max: 60 } },
            domain_context: { channel_id: CHANNEL_ID, idea_id: IDEA_ID },
          },
        },
        rpcImpl: async () => ({
          data: {
            job_id: JOB_ID,
            status: "completed",
            episode_status: "scripting",
            fencing_token: 4,
            resource_status: "free",
            idempotent_replay: false,
          },
          error: null,
        }),
      });
      const resTifa = await hTifa.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 4,
            process_confirmed_stopped: true,
            provider_used: "antigravity_cli",
            result_json: {
              agent_id: "tifa",
              output: {
                hooks: [
                  { label: "A", text: "Hook A", score: 78, rationale: "Oke", isWinner: false },
                  { label: "B", text: "Hook B", score: 92, rationale: "Paling kuat", isWinner: true },
                  { label: "C", text: "Hook C", score: 81, rationale: "Lumayan", isWinner: false },
                ],
                selectedHookLabel: "B",
                hypeScore: 88,
                estimatedDurationSec: 52,
                fullScript: "Naskah penuh Kiko di warung kopi.",
              },
            },
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resTifa.status, 200);
      assert.equal(hTifa.rpcCalls.length, 1);
      assert.equal(hTifa.rpcCalls[0].fnName, "worker_complete_ai_text_job_atomic");
      assert.equal(hTifa.rpcCalls[0].params.p_domain_payload_json.idea_id, IDEA_ID);
      assert.equal(hTifa.rpcCalls[0].params.p_domain_payload_json.hook_score, 92);
      assert.equal(hTifa.forbiddenWriteCalls.length, 0);

      // Rohan on LunaVault strips cameraPlan
      const hRohan = makeStep3bHarness({
        channel: LUNAVAULT_CHANNEL,
        workerJob: {
          id: JOB_ID,
          job_type: "ai_text",
          payload_json: { agent_id: "rohan" },
          config_snapshot_json: {
            agent_id: "rohan",
            channel_slug: "lunavault",
            validation_options: {
              channelSlug: "lunavault",
              allowedCharacters: ["Sang Arsiparis"],
            },
          },
        },
        rpcImpl: async () => ({
          data: {
            job_id: JOB_ID,
            status: "completed",
            episode_status: "waiting_script_approval",
            idempotent_replay: false,
          },
          error: null,
        }),
      });
      const resRohan = await hRohan.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 5,
            process_confirmed_stopped: true,
            result_json: {
              agent_id: "rohan",
              output: {
                scenes: [
                  {
                    timeRange: "00:00-00:02",
                    durationSec: 2,
                    location: "Ruang Arsip",
                    character: "Sang Arsiparis",
                    expressionOrPose: "Menatap berkas",
                    camera: "Close-Up",
                    highlightText: "BERKAS HILANG",
                    cameraPlan: { preset: "snap_zoom_in" },
                  },
                  {
                    timeRange: "00:02-00:04",
                    durationSec: 2,
                    location: "Ruang Arsip",
                    character: "Sang Arsiparis",
                    expressionOrPose: "Membuka map",
                    camera: "Medium Shot",
                    highlightText: "TAHUN 1998",
                  },
                  {
                    timeRange: "00:04-00:06",
                    durationSec: 2,
                    location: "Ruang Arsip",
                    character: "Sang Arsiparis",
                    expressionOrPose: "Berbisik",
                    camera: "Slow Zoom-In",
                    highlightText: "RAHASIA BESAR",
                  },
                ],
              },
            },
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resRohan.status, 200);
      assert.equal(
        "cameraPlan" in hRohan.rpcCalls[0].params.p_domain_payload_json.storyboard_json[0],
        false
      );
      assert.equal(hRohan.forbiddenWriteCalls.length, 0);

      // Evelyn serializes 4 platforms + idempotent replay pass-through
      const hEvelyn = makeStep3bHarness({
        workerJob: {
          id: JOB_ID,
          job_type: "ai_text",
          payload_json: { agent_id: "evelyn" },
          config_snapshot_json: { agent_id: "evelyn", channel_slug: "distriklol" },
        },
        rpcImpl: async () => ({
          data: {
            job_id: JOB_ID,
            status: "completed",
            idempotent_replay: true,
          },
          error: null,
        }),
      });
      const resEvelyn = await hEvelyn.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 6,
            process_confirmed_stopped: true,
            result_json: {
              agent_id: "evelyn",
              output: {
                youtubeShorts: { seoTitle: "Sandal Hilang!", caption: "Tonton sampai habis", hashtags: ["#shorts"] },
                tiktok: { caption: "Kiko panik", hashtags: ["#fyp"] },
                instagramReels: { caption: "Reels komedi", hashtags: ["#reels"] },
                facebookReels: { caption: "FB komedi", hashtags: ["#komedi"] },
              },
            },
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resEvelyn.status, 200);
      assert.equal((await resEvelyn.json()).idempotent_replay, true);
      assert.equal(hEvelyn.rpcCalls[0].params.p_domain_payload_json.captions_json.length, 4);
      assert.equal(hEvelyn.forbiddenWriteCalls.length, 0);
    });
  });

  await test("C3. complete (F-3B-01/02/03/05): Nolan all-duplicates (409), Rohan Distriklol cameraPlan sanitized, stale fencing (409), missing/corrupt snapshot (400), missing Content-Type (415), non-object RPC (500)", async () => {
    await withEnv({ WORKER_API_TOKEN: WORKER_TOKEN }, async () => {
      // Missing Content-Type -> 415
      const hCt = makeStep3bHarness();
      const resNoCt = await hCt.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          { job_id: JOB_ID, worker_id: "w1", fencing_token: 1, result_json: {}, process_confirmed_stopped: true },
          { authorization: `Bearer ${WORKER_TOKEN}`, contentType: null }
        )
      );
      assert.equal(resNoCt.status, 415);

      // Missing / null / invalid config_snapshot_json -> 400 VALIDATION_FAILED (F-3B-02)
      for (const badSnap of [null, [], "broken", { agent_id: "rohan", channel_slug: "distriklol" }]) {
        const hBadSnap = makeStep3bHarness({
          workerJob: {
            id: JOB_ID,
            job_type: "ai_text",
            payload_json: { agent_id: "rohan" },
            config_snapshot_json: badSnap,
          },
        });
        const resBadSnap = await hBadSnap.completeRoute.POST(
          makeRequest(
            "/api/worker/ai-text/complete",
            {
              job_id: JOB_ID,
              worker_id: "w1",
              fencing_token: 7,
              process_confirmed_stopped: true,
              result_json: { agent_id: "rohan", output: { scenes: [] } },
            },
            { authorization: `Bearer ${WORKER_TOKEN}` }
          )
        );
        assert.equal(resBadSnap.status, 400);
        assert.equal((await resBadSnap.json()).code, "VALIDATION_FAILED");
        assert.equal(hBadSnap.rpcCalls.length, 0);
      }

      // Nolan all ideas duplicate -> 409 CONFLICT_DUPLICATE_IDEAS
      const hNolanDup = makeStep3bHarness({
        workerJob: {
          id: JOB_ID,
          job_type: "ai_text",
          payload_json: { agent_id: "nolan" },
          config_snapshot_json: {
            agent_id: "nolan",
            channel_slug: "distriklol",
            validation_options: {
              existingIdeaTitles: ["Ide 1", "Ide 2", "Ide 3"],
              hasProvidedSource: false,
            },
          },
        },
      });
      const dupIdeas = [1, 2, 3].map((i) => ({
        title: `Ide ${i}`,
        summary: `Ringkasan ${i}`,
        sourceReference: null,
        relevanceReason: "Cocok",
        duplicateCheck: {
          normalizedTitle: `ide ${i}`,
          isPotentialDuplicate: false,
          matchedExistingTitle: null,
          duplicateReason: null,
        },
      }));
      const resNolanDup = await hNolanDup.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "w1",
            fencing_token: 8,
            process_confirmed_stopped: true,
            result_json: { agent_id: "nolan", output: { ideas: dupIdeas } },
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resNolanDup.status, 409);
      assert.equal((await resNolanDup.json()).code, "CONFLICT_DUPLICATE_IDEAS");
      assert.equal(hNolanDup.rpcCalls.length, 0);

      // Rohan Distriklol sanitizes cameraPlan (keeps valid preset/holdRatio, strips invalid fields)
      const hDistriklol = makeStep3bHarness({
        workerJob: {
          id: JOB_ID,
          job_type: "ai_text",
          payload_json: { agent_id: "rohan" },
          config_snapshot_json: {
            agent_id: "rohan",
            channel_slug: "distriklol",
            validation_options: {
              channelSlug: "distriklol",
              allowedCharacters: ["Kiko", "Bara"],
            },
          },
        },
        rpcImpl: async () => ({
          data: { job_id: JOB_ID, status: "completed", episode_status: "waiting_script_approval" },
          error: null,
        }),
      });
      const validDistriklolScenes = [
        {
          timeRange: "00:00-00:02",
          durationSec: 2,
          location: "Warung",
          character: "Kiko",
          expressionOrPose: "Kaget",
          camera: "Snap Zoom",
          highlightText: "SANDAL HILANG",
          cameraPlan: {
            preset: "snap_zoom_in",
            holdRatio: 0.7,
            easing: "invalid_easing_value",
          },
        },
        {
          timeRange: "00:02-00:04",
          durationSec: 2,
          location: "Warung",
          character: "Bara",
          expressionOrPose: "Tertawa",
          camera: "Medium Shot",
          highlightText: "KOPI TUMPAH",
        },
        {
          timeRange: "00:04-00:06",
          durationSec: 2,
          location: "Pos Ronda",
          character: "Kiko",
          expressionOrPose: "Panik",
          camera: "Close-Up",
          highlightText: "LARIII",
        },
      ];
      const resDistriklol = await hDistriklol.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "w1",
            fencing_token: 9,
            process_confirmed_stopped: true,
            result_json: { agent_id: "rohan", output: { scenes: validDistriklolScenes } },
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resDistriklol.status, 200);
      const sentPlan =
        hDistriklol.rpcCalls[0].params.p_domain_payload_json.storyboard_json[0].cameraPlan;
      assert.equal(sentPlan.preset, "snap_zoom_in");
      assert.equal(sentPlan.holdRatio, 0.7);
      assert.equal("easing" in sentPlan, false);

      // Stale fencing token -> 409 CONFLICT_STALE_FENCING_TOKEN
      const hStale = makeStep3bHarness({
        workerJob: {
          id: JOB_ID,
          job_type: "ai_text",
          payload_json: { agent_id: "rohan" },
          config_snapshot_json: {
            agent_id: "rohan",
            channel_slug: "distriklol",
            validation_options: { channelSlug: "distriklol", allowedCharacters: ["Kiko", "Bara"] },
          },
        },
        rpcImpl: async () => ({
          data: null,
          error: { code: "P0409", message: "CONFLICT_STALE_FENCING_TOKEN" },
        }),
      });
      const resStale = await hStale.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "w1",
            fencing_token: 9,
            process_confirmed_stopped: true,
            result_json: { agent_id: "rohan", output: { scenes: validDistriklolScenes } },
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resStale.status, 409);
      assert.equal((await resStale.json()).code, "CONFLICT_STALE_FENCING_TOKEN");

      // Non-object / null RPC return -> 500 INTERNAL_ERROR (F-3B-01)
      const hNullRpc = makeStep3bHarness({
        workerJob: {
          id: JOB_ID,
          job_type: "ai_text",
          payload_json: { agent_id: "rohan" },
          config_snapshot_json: {
            agent_id: "rohan",
            channel_slug: "distriklol",
            validation_options: { channelSlug: "distriklol", allowedCharacters: ["Kiko", "Bara"] },
          },
        },
        rpcImpl: async () => ({ data: null, error: null }),
      });
      const resNull = await hNullRpc.completeRoute.POST(
        makeRequest(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "w1",
            fencing_token: 9,
            process_confirmed_stopped: true,
            result_json: { agent_id: "rohan", output: { scenes: validDistriklolScenes } },
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resNull.status, 500);
      assert.equal((await resNull.json()).code, "INTERNAL_ERROR");
    });
  });

  // -------------------------------------------------------------------------
  // D. Worker Presence Tests (`POST /api/worker/presence`)
  // -------------------------------------------------------------------------
  await test("D1. presence: requires Worker Bearer token, calls worker_report_presence only, never touches jobs/leases", async () => {
    await withEnv({ WORKER_API_TOKEN: WORKER_TOKEN, CEO_SESSION_SECRET: CEO_SECRET }, async () => {
      const h = makeStep3bHarness({
        rpcImpl: async (_fn, params) => ({
          data: {
            worker_id: params.p_worker_id,
            reported_status: params.p_status,
            effective_status: params.p_status,
            is_online: params.p_status !== "offline",
            quarantined: params.p_quarantined,
            last_seen_at: "2026-12-12T12:00:00Z",
            offline_threshold_seconds: 90,
          },
          error: null,
        }),
      });
      const ceoCookie = await h.auth.createSessionToken();

      // CEO cookie rejected on Worker route
      const resCeo = await h.presenceRoute.POST(
        makeRequest("/api/worker/presence", { worker_id: "w1" }, { sessionCookie: ceoCookie })
      );
      assert.equal(resCeo.status, 401);

      const resOk = await h.presenceRoute.POST(
        makeRequest(
          "/api/worker/presence",
          { worker_id: "laptop-worker-1", status: "busy", quarantined: false },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resOk.status, 200);
      const body = await resOk.json();
      assert.equal(body.ok, true);
      assert.equal(body.effective_status, "busy");
      assert.equal(body.offline_threshold_seconds, 90);
      assert.equal(h.rpcCalls.length, 1);
      assert.equal(h.rpcCalls[0].fnName, "worker_report_presence");
      assert.equal(h.forbiddenWriteCalls.length, 0);

      // Missing Content-Type -> 415 (F-3B-03)
      const resNoCt = await h.presenceRoute.POST(
        makeRequest(
          "/api/worker/presence",
          { worker_id: "laptop-worker-1", status: "online" },
          { authorization: `Bearer ${WORKER_TOKEN}`, contentType: null }
        )
      );
      assert.equal(resNoCt.status, 415);
      assert.equal((await resNoCt.json()).code, "UNSUPPORTED_MEDIA_TYPE");

      // Non-object RPC return -> 500 INTERNAL_ERROR (F-3B-01)
      const hBadRpc = makeStep3bHarness({
        rpcImpl: async () => ({ data: "not-an-object", error: null }),
      });
      const res500 = await hBadRpc.presenceRoute.POST(
        makeRequest(
          "/api/worker/presence",
          { worker_id: "laptop-worker-1", status: "online" },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(res500.status, 500);
      assert.equal((await res500.json()).code, "INTERNAL_ERROR");
    });
  });

  // -------------------------------------------------------------------------
  // E. CEO Clear Quarantine Tests (`POST /api/studio/quarantine/clear`)
  // -------------------------------------------------------------------------
  await test("E1. clear-quarantine: requires CEO cookie (rejects Worker Bearer token), rejects client ceo_session_ref & unconfirmed stop", async () => {
    await withEnv({ WORKER_API_TOKEN: WORKER_TOKEN, CEO_SESSION_SECRET: CEO_SECRET }, async () => {
      const h = makeStep3bHarness();
      const ceoCookie = await h.auth.createSessionToken();

      // Proxy rejects Worker Bearer token on /api/studio/quarantine/clear
      const proxyRes = await h.proxyMod.proxy(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 1,
            reason: "Verified stopped",
            confirmed_processes_stopped: true,
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(proxyRes.status, 401);

      // Route handler rejects Worker Bearer token without CEO cookie
      const resBearer = await h.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 1,
            reason: "Verified stopped",
            confirmed_processes_stopped: true,
          },
          { authorization: `Bearer ${WORKER_TOKEN}` }
        )
      );
      assert.equal(resBearer.status, 401);

      // Rejects client-supplied ceo_session_ref
      const resSpoofRef = await h.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 1,
            reason: "Verified stopped",
            confirmed_processes_stopped: true,
            ceo_session_ref: "spoofed-ref",
          },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resSpoofRef.status, 400);

      // Rejects confirmed_processes_stopped === false
      const resUnconfirmed = await h.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 1,
            reason: "Not sure",
            confirmed_processes_stopped: false,
          },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resUnconfirmed.status, 409);
      assert.equal((await resUnconfirmed.json()).code, "CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED");
      assert.equal(h.rpcCalls.length, 0);
    });
  });

  await test("E2. clear-quarantine: derives hashed ceo_session_ref (never raw cookie), calls studio_clear_quarantine, maps mismatch & running-job conflicts", async () => {
    await withEnv({ CEO_SESSION_SECRET: CEO_SECRET }, async () => {
      const h = makeStep3bHarness({
        rpcImpl: async (_fn, params) => ({
          data: {
            cleared: true,
            cleared_quarantine_id: params.p_expected_quarantine_id,
            cleared_epoch: params.p_expected_epoch,
            resource_status: "free",
          },
          error: null,
        }),
      });
      const ceoCookie = await h.auth.createSessionToken();

      const resOk = await h.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 2,
            reason: "Task Manager verified zero agy/ffmpeg processes",
            confirmed_processes_stopped: true,
          },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resOk.status, 200);
      assert.equal(resOk.headers.get("cache-control"), "no-store, no-cache, must-revalidate");
      const body = await resOk.json();
      assert.equal(body.ok, true);
      assert.equal(body.cleared, true);
      assert.equal(h.rpcCalls.length, 1);
      assert.equal(h.rpcCalls[0].fnName, "studio_clear_quarantine");

      const sentRef = h.rpcCalls[0].params.p_ceo_session_ref;
      assert.match(sentRef, /^ceo:[0-9a-f]{24}$/);
      assert.equal(sentRef.includes(ceoCookie), false);

      // Conflict: quarantine mismatch
      const hMismatch = makeStep3bHarness({
        rpcImpl: async () => ({
          data: null,
          error: { code: "P0409", message: "CONFLICT_QUARANTINE_MISMATCH" },
        }),
      });
      const resMismatch = await hMismatch.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 99,
            reason: "Wrong epoch",
            confirmed_processes_stopped: true,
          },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resMismatch.status, 409);
      assert.equal((await resMismatch.json()).code, "CONFLICT_QUARANTINE_MISMATCH");

      // Conflict: running heavy job still exists
      const hRunning = makeStep3bHarness({
        rpcImpl: async () => ({
          data: null,
          error: { code: "P0409", message: "CONFLICT_RUNNING_HEAVY_JOB_EXISTS" },
        }),
      });
      const resRunning = await hRunning.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 2,
            reason: "Running job still exists",
            confirmed_processes_stopped: true,
          },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resRunning.status, 409);
      assert.equal((await resRunning.json()).code, "CONFLICT_RUNNING_HEAVY_JOB_EXISTS");

      // Invalid reason & invalid expected_epoch -> 400 (F-3B-05)
      const resBadReason = await h.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 2,
            reason: "   ",
            confirmed_processes_stopped: true,
          },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resBadReason.status, 400);

      const resBadEpoch = await h.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 0,
            reason: "Valid reason",
            confirmed_processes_stopped: true,
          },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(resBadEpoch.status, 400);

      // Missing Content-Type -> 415 (F-3B-03)
      const resNoCt = await h.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 2,
            reason: "Valid reason",
            confirmed_processes_stopped: true,
          },
          { sessionCookie: ceoCookie, contentType: null }
        )
      );
      assert.equal(resNoCt.status, 415);
      assert.equal((await resNoCt.json()).code, "UNSUPPORTED_MEDIA_TYPE");

      // Non-object RPC return -> 500 INTERNAL_ERROR (F-3B-01)
      const hNullRpc = makeStep3bHarness({
        rpcImpl: async () => ({ data: null, error: null }),
      });
      const res500 = await hNullRpc.clearQuarantineRoute.POST(
        makeRequest(
          "/api/studio/quarantine/clear",
          {
            expected_quarantine_id: QUARANTINE_ID,
            expected_epoch: 2,
            reason: "Valid reason",
            confirmed_processes_stopped: true,
          },
          { sessionCookie: ceoCookie }
        )
      );
      assert.equal(res500.status, 500);
      assert.equal((await res500.json()).code, "INTERNAL_ERROR");

      // Rate limit 429 on clear-quarantine (F-3B-05)
      const hRate = makeStep3bHarness({
        rpcImpl: async () => ({ data: { cleared: true }, error: null }),
      });
      const rateCookie = await hRate.auth.createSessionToken();
      let got429 = false;
      for (let i = 0; i < 12; i += 1) {
        const r = await hRate.clearQuarantineRoute.POST(
          makeRequest(
            "/api/studio/quarantine/clear",
            {
              expected_quarantine_id: QUARANTINE_ID,
              expected_epoch: 2,
              reason: "Valid reason",
              confirmed_processes_stopped: true,
            },
            { sessionCookie: rateCookie }
          )
        );
        if (r.status === 429) {
          got429 = true;
          assert.equal((await r.json()).code, "RATE_LIMITED");
          assert.ok(r.headers.get("retry-after"));
          break;
        }
      }
      assert.equal(got429, true);
    });
  });

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${results.length})`);
}

run();
