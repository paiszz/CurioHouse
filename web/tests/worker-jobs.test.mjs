/**
 * Phase 2.1 — Offline Unit Tests for Worker Job Enqueue (`worker-jobs.ts` & `POST /api/worker/jobs`)
 *
 * 100% offline: uses mock Supabase RPC & mock NextResponse.
 * Zero real API keys, zero internet requests, zero remote DB mutations.
 *
 * Run from `web/`:
 *   node tests/worker-jobs.test.mjs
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
  buildMediaStoragePath,
  enqueueWorkerJob,
  isAllowedYtDlpUrl,
  mapWorkerRpcErrorToFailure,
  parseEnqueueWorkerJobPayload,
} = loadTsModule(path.join(SRC_ROOT, "lib/supabase/worker-jobs.ts"));

const EPISODE_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = "77777777-7777-4777-8777-777777777777";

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
  await test("1. Validasi payload enqueue menolak UUID salah, jobType tak dikenal, & field shell/path injection", async () => {
    assert.equal(parseEnqueueWorkerJobPayload(null).valid, false);
    assert.equal(
      parseEnqueueWorkerJobPayload({ episodeId: "bad-uuid", jobType: "audio" })
        .valid,
      false
    );
    assert.equal(
      parseEnqueueWorkerJobPayload({ episodeId: EPISODE_ID, jobType: "shell" })
        .valid,
      false
    );
    assert.equal(
      parseEnqueueWorkerJobPayload({
        episodeId: EPISODE_ID,
        jobType: "audio",
        command: "rm -rf /",
      }).valid,
      false
    );
    assert.equal(
      parseEnqueueWorkerJobPayload({
        episodeId: EPISODE_ID,
        jobType: "render",
        filePath: "../../etc/passwd",
      }).valid,
      false
    );
    assert.equal(
      parseEnqueueWorkerJobPayload({
        episodeId: EPISODE_ID,
        jobType: "audio",
        sourceUrl: "https://youtube.com/watch?v=abc",
      }).valid,
      false
    );
    assert.equal(
      parseEnqueueWorkerJobPayload({
        episodeId: EPISODE_ID,
        jobType: "yt_dlp",
        sourceUrl: "https://evil.example.com/video",
      }).valid,
      false
    );
    assert.equal(
      parseEnqueueWorkerJobPayload({
        episodeId: EPISODE_ID,
        jobType: "yt_dlp",
        sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      }).valid,
      true
    );
    assert.equal(
      parseEnqueueWorkerJobPayload({
        episodeId: EPISODE_ID,
        jobType: "audio",
        channelSlug: "distriklol",
        maxAttempts: 1,
      }).valid,
      true
    );
    assert.equal(
      parseEnqueueWorkerJobPayload({
        episodeId: EPISODE_ID,
        jobType: "audio",
        channelSlug: "distriklol",
        maxAttempts: 3,
      }).valid,
      false
    );
    assert.equal(isAllowedYtDlpUrl("https://youtu.be/abc123"), true);
    assert.equal(isAllowedYtDlpUrl("file:///etc/passwd"), false);
  });

  await test("2. buildMediaStoragePath menghasilkan path kanonik & memblokir path traversal", async () => {
    assert.equal(
      buildMediaStoragePath("distriklol", EPISODE_ID, "final_audio"),
      `distriklol/${EPISODE_ID}/audio/final_audio.mp3`
    );
    assert.equal(
      buildMediaStoragePath("lunavault", EPISODE_ID, "timestamps"),
      `lunavault/${EPISODE_ID}/audio/timestamps.json`
    );
    assert.equal(
      buildMediaStoragePath("distriklol", EPISODE_ID, "final_video"),
      `distriklol/${EPISODE_ID}/video/final_video.mp4`
    );
    assert.throws(() =>
      buildMediaStoragePath("../evil", EPISODE_ID, "final_audio")
    );
    assert.throws(() =>
      buildMediaStoragePath("distriklol", "../bad", "final_audio")
    );
  });

  await test("3. enqueueWorkerJob berhasil memanggil worker_enqueue_job & memetakan hasil DTO", async () => {
    let capturedRpc = null;
    const mockSupabase = {
      rpc: async (fnName, params) => {
        capturedRpc = { fnName, params };
        return {
          data: {
            job_id: JOB_ID,
            episode_id: EPISODE_ID,
            channel_slug: "distriklol",
            job_type: "audio",
            status: "queued",
            attempts: 0,
            max_attempts: 1,
            created_at: "2026-11-28T00:00:00.000Z",
          },
          error: null,
        };
      },
    };

    const res = await enqueueWorkerJob(
      { episodeId: EPISODE_ID, jobType: "audio", channelSlug: "distriklol" },
      { supabase: mockSupabase }
    );

    assert.equal(res.ok, true);
    assert.equal(capturedRpc.fnName, "worker_enqueue_job");
    assert.equal(capturedRpc.params.p_episode_id, EPISODE_ID);
    assert.equal(capturedRpc.params.p_job_type, "audio");
    assert.equal(capturedRpc.params.p_max_attempts, 1);
    assert.equal(res.job.id, JOB_ID);
    assert.equal(res.job.status, "queued");
    assert.equal(res.job.maxAttempts, 1);
  });

  await test("4. Pemetaan error RPC: duplicate job (409), invalid status (409), not found (404), & DB error aman (500)", async () => {
    assert.equal(
      mapWorkerRpcErrorToFailure({
        code: "P0409",
        message: "CONFLICT_DUPLICATE_ACTIVE_JOB",
      }).status,
      409
    );
    assert.equal(
      mapWorkerRpcErrorToFailure({
        code: "23505",
        message: "duplicate key value violates unique constraint",
      }).status,
      409
    );
    assert.equal(
      mapWorkerRpcErrorToFailure({
        code: "P0409",
        message: "CONFLICT_MISSING_AUDIO_URL",
      }).status,
      409
    );
    assert.equal(
      mapWorkerRpcErrorToFailure({
        code: "P0002",
        message: "EPISODE_CHANNEL_MISMATCH",
      }).status,
      404
    );
    assert.equal(
      mapWorkerRpcErrorToFailure({
        code: "22023",
        message: "INVALID_JOB_TYPE",
      }).status,
      400
    );

    const dbFail = await enqueueWorkerJob(
      { episodeId: EPISODE_ID, jobType: "audio" },
      {
        supabase: {
          rpc: async () => ({
            data: null,
            error: {
              code: "XX000",
              message: "relation pg_internal_secret failed",
            },
          }),
        },
      }
    );
    assert.equal(dbFail.ok, false);
    assert.equal(dbFail.status, 500);
    assert.ok(!dbFail.error.includes("pg_internal_secret"));
  });

  await test("5. Route POST /api/worker/jobs: CEO auth (401), rate limit (429), bad payload (400), duplicate (409), & success (201)", async () => {
    let authAllowed = false;
    let rateAllowed = true;
    let rpcOutcome = {
      ok: true,
      message: "Tugas masuk antrean.",
      job: {
        id: JOB_ID,
        episodeId: EPISODE_ID,
        channelSlug: "distriklol",
        jobType: "audio",
        status: "queued",
        attempts: 0,
        maxAttempts: 3,
        createdAt: "2026-11-28T00:00:00.000Z",
      },
    };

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

    const route = loadTsModule(
      path.join(SRC_ROOT, "app/api/worker/jobs/route.ts"),
      {
        "next/server": nextMock,
        "@/lib/auth": {
          SESSION_COOKIE_NAME: "curiohouse_session",
          verifySessionToken: async () => authAllowed,
        },
        "@/lib/ai/rate-limit": {
          deriveAiRateLimitKey: () => "ceo-worker:test",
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
                  retryAfterSeconds: 18,
                  resetAt: 0,
                },
        },
        "@/lib/supabase/server": {
          getSupabaseEnvStatus: () => ({ hasUrl: true, hasServerSecretKey: true }),
        },
        "@/lib/supabase/worker-jobs": {
          parseEnqueueWorkerJobPayload,
          enqueueWorkerJob: async () => rpcOutcome,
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
    assert.equal((await route.POST(makeReq(undefined, {}))).status, 401);

    // 429
    authAllowed = true;
    rateAllowed = false;
    const rl = await route.POST(
      makeReq("valid-tok", { episodeId: EPISODE_ID, jobType: "audio" })
    );
    assert.equal(rl.status, 429);
    assert.equal(rl.headers.get("retry-after"), "18");

    // 400
    rateAllowed = true;
    assert.equal(
      (await route.POST(makeReq("valid-tok", { episodeId: "bad" }))).status,
      400
    );

    // 201 Created
    const okRes = await route.POST(
      makeReq("valid-tok", { episodeId: EPISODE_ID, jobType: "audio" })
    );
    assert.equal(okRes.status, 201);
    const okBody = await okRes.json();
    assert.equal(okBody.ok, true);
    assert.equal(okBody.job.id, JOB_ID);

    // 409 Duplicate
    rpcOutcome = {
      ok: false,
      status: 409,
      error: "Sudah terdapat job worker aktif.",
    };
    const dupRes = await route.POST(
      makeReq("valid-tok", { episodeId: EPISODE_ID, jobType: "audio" })
    );
    assert.equal(dupRes.status, 409);
  });

  await test("6. Route POST /api/worker/jobs mengembalikan 503 saat env Supabase hilang & 400 untuk malformed JSON", async () => {
    moduleCache.clear();
    let hasDbEnv = false;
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

    const routeEnv = loadTsModule(
      path.join(SRC_ROOT, "app/api/worker/jobs/route.ts"),
      {
        "next/server": nextMock,
        "@/lib/auth": {
          SESSION_COOKIE_NAME: "curiohouse_session",
          verifySessionToken: async () => true,
        },
        "@/lib/ai/rate-limit": {
          deriveAiRateLimitKey: () => "ceo-worker:env-test",
          consumeAiRateLimit: () => ({
            allowed: true,
            limit: 10,
            remaining: 9,
            retryAfterSeconds: 0,
            resetAt: 0,
          }),
        },
        "@/lib/supabase/server": {
          getSupabaseEnvStatus: () => ({
            hasUrl: hasDbEnv,
            hasServerSecretKey: hasDbEnv,
          }),
        },
        "@/lib/supabase/worker-jobs": {
          parseEnqueueWorkerJobPayload,
          enqueueWorkerJob: async () => ({
            ok: false,
            status: 500,
            error: "Should not reach RPC",
          }),
        },
      }
    );

    // 503 when Supabase env missing
    hasDbEnv = false;
    const res503 = await routeEnv.POST({
      cookies: {
        get: (n) =>
          n === "curiohouse_session" ? { value: "valid-tok" } : undefined,
      },
      json: async () => ({ episodeId: EPISODE_ID, jobType: "audio" }),
    });
    assert.equal(res503.status, 503);

    // 400 when request.json() throws SyntaxError (malformed JSON)
    hasDbEnv = true;
    const resMalformed = await routeEnv.POST({
      cookies: {
        get: (n) =>
          n === "curiohouse_session" ? { value: "valid-tok" } : undefined,
      },
      json: async () => {
        throw new SyntaxError("Unexpected token } in JSON");
      },
    });
    assert.equal(resMalformed.status, 400);
    const malformedBody = await resMalformed.json();
    assert.equal(malformedBody.ok, false);
  });

  await test("7. Stage 3H.3.1 + 3H.6.1 Server-authoritative retry policy: audio & render terkunci maxAttempts=1, yt_dlp tetap default 3 & rentang 1..10", async () => {
    // 1. Payload validation for audio & render (only omitted or 1 allowed)
    for (const lockedType of ["audio", "render"]) {
      assert.equal(
        parseEnqueueWorkerJobPayload({
          episodeId: EPISODE_ID,
          jobType: lockedType,
          channelSlug: "distriklol",
        }).valid,
        true
      );
      assert.equal(
        parseEnqueueWorkerJobPayload({
          episodeId: EPISODE_ID,
          jobType: lockedType,
          channelSlug: "distriklol",
          maxAttempts: 1,
        }).valid,
        true
      );

      for (const invalidAttempts of [0, -1, 1.5, 2, 3, 5, 10, 11]) {
        const parsed = parseEnqueueWorkerJobPayload({
          episodeId: EPISODE_ID,
          jobType: lockedType,
          channelSlug: "distriklol",
          maxAttempts: invalidAttempts,
        });
        assert.equal(
          parsed.valid,
          false,
          `${lockedType} maxAttempts=${invalidAttempts} must be rejected`
        );
      }
    }

    // 2. Payload validation for yt_dlp retains 1..10
    for (const allowedAttempts of [1, 2, 3, 5, 10]) {
      assert.equal(
        parseEnqueueWorkerJobPayload({
          episodeId: EPISODE_ID,
          jobType: "yt_dlp",
          sourceUrl: "https://youtu.be/dQw4w9WgXcQ",
          maxAttempts: allowedAttempts,
        }).valid,
        true
      );
    }
    assert.equal(
      parseEnqueueWorkerJobPayload({
        episodeId: EPISODE_ID,
        jobType: "yt_dlp",
        maxAttempts: 0,
      }).valid,
      false
    );
    assert.equal(
      parseEnqueueWorkerJobPayload({
        episodeId: EPISODE_ID,
        jobType: "yt_dlp",
        maxAttempts: 11,
      }).valid,
      false
    );

    // 3. Route POST /api/worker/jobs rejects audio & render maxAttempts 2, 3, 10 with HTTP 400 before RPC
    moduleCache.clear();
    let rpcCalledCount = 0;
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
    const route = loadTsModule(
      path.join(SRC_ROOT, "app/api/worker/jobs/route.ts"),
      {
        "next/server": nextMock,
        "@/lib/auth": {
          SESSION_COOKIE_NAME: "curiohouse_session",
          verifySessionToken: async () => true,
        },
        "@/lib/ai/rate-limit": {
          deriveAiRateLimitKey: () => "ceo-worker:media-policy",
          consumeAiRateLimit: () => ({
            allowed: true,
            limit: 20,
            remaining: 19,
            retryAfterSeconds: 0,
            resetAt: 0,
          }),
        },
        "@/lib/supabase/server": {
          getSupabaseEnvStatus: () => ({
            hasUrl: true,
            hasServerSecretKey: true,
          }),
        },
        "@/lib/supabase/worker-jobs": {
          parseEnqueueWorkerJobPayload,
          enqueueWorkerJob: async () => {
            rpcCalledCount += 1;
            return {
              ok: false,
              status: 500,
              error: "RPC must not be called for invalid audio/render maxAttempts",
            };
          },
        },
      }
    );

    for (const lockedType of ["audio", "render"]) {
      for (const rejectedAttempts of [2, 3, 10]) {
        const res = await route.POST({
          cookies: {
            get: (n) =>
              n === "curiohouse_session" ? { value: "valid-tok" } : undefined,
          },
          json: async () => ({
            episodeId: EPISODE_ID,
            jobType: lockedType,
            channelSlug: "distriklol",
            maxAttempts: rejectedAttempts,
          }),
        });
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.ok, false);
      }
    }
    assert.equal(rpcCalledCount, 0);

    // 4. RPC p_max_attempts per job type & preservation of all other RPC parameters
    const rpcCalls = [];
    const mockSupabase = {
      rpc: async (fnName, params) => {
        rpcCalls.push({ fnName, params });
        return {
          data: {
            job_id: JOB_ID,
            episode_id: params.p_episode_id,
            channel_slug: params.p_channel_slug ?? "distriklol",
            job_type: params.p_job_type,
            status: "queued",
            attempts: 0,
            max_attempts: params.p_max_attempts,
            created_at: "2026-12-16T00:45:00.000Z",
          },
          error: null,
        };
      },
    };

    // audio without maxAttempts -> p_max_attempts: 1
    const audioDefaultRes = await enqueueWorkerJob(
      { episodeId: EPISODE_ID, jobType: "audio", channelSlug: "distriklol" },
      { supabase: mockSupabase }
    );
    assert.equal(audioDefaultRes.ok, true);
    assert.equal(audioDefaultRes.job.maxAttempts, 1);
    assert.deepEqual(rpcCalls[0], {
      fnName: "worker_enqueue_job",
      params: {
        p_episode_id: EPISODE_ID,
        p_job_type: "audio",
        p_payload_json: {},
        p_channel_slug: "distriklol",
        p_max_attempts: 1,
      },
    });

    // audio defense-in-depth even if direct internal caller passes maxAttempts: 3 -> still p_max_attempts: 1
    const audioDirectRes = await enqueueWorkerJob(
      {
        episodeId: EPISODE_ID,
        jobType: "audio",
        channelSlug: "distriklol",
        maxAttempts: 3,
      },
      { supabase: mockSupabase }
    );
    assert.equal(audioDirectRes.ok, true);
    assert.equal(rpcCalls[1].params.p_max_attempts, 1);

    // render without maxAttempts -> p_max_attempts: 1
    const renderDefaultRes = await enqueueWorkerJob(
      { episodeId: EPISODE_ID, jobType: "render", channelSlug: "distriklol" },
      { supabase: mockSupabase }
    );
    assert.equal(renderDefaultRes.ok, true);
    assert.equal(renderDefaultRes.job.maxAttempts, 1);
    assert.deepEqual(rpcCalls[2], {
      fnName: "worker_enqueue_job",
      params: {
        p_episode_id: EPISODE_ID,
        p_job_type: "render",
        p_payload_json: {},
        p_channel_slug: "distriklol",
        p_max_attempts: 1,
      },
    });

    // render defense-in-depth even if direct internal caller passes maxAttempts: 5 -> still p_max_attempts: 1
    const renderDirectRes = await enqueueWorkerJob(
      {
        episodeId: EPISODE_ID,
        jobType: "render",
        channelSlug: "lunavault",
        maxAttempts: 5,
      },
      { supabase: mockSupabase }
    );
    assert.equal(renderDirectRes.ok, true);
    assert.equal(rpcCalls[3].params.p_max_attempts, 1);
    assert.equal(rpcCalls[3].params.p_channel_slug, "lunavault");

    // yt_dlp without maxAttempts -> default 3 & preserves sourceUrl
    const ytdlpDefaultRes = await enqueueWorkerJob(
      {
        episodeId: EPISODE_ID,
        jobType: "yt_dlp",
        sourceUrl: "https://youtu.be/dQw4w9WgXcQ",
      },
      { supabase: mockSupabase }
    );
    assert.equal(ytdlpDefaultRes.ok, true);
    assert.deepEqual(rpcCalls[4], {
      fnName: "worker_enqueue_job",
      params: {
        p_episode_id: EPISODE_ID,
        p_job_type: "yt_dlp",
        p_payload_json: { sourceUrl: "https://youtu.be/dQw4w9WgXcQ" },
        p_channel_slug: null,
        p_max_attempts: 3,
      },
    });

    // yt_dlp explicit maxAttempts: 10
    const ytdlpExplicitRes = await enqueueWorkerJob(
      {
        episodeId: EPISODE_ID,
        jobType: "yt_dlp",
        maxAttempts: 10,
      },
      { supabase: mockSupabase }
    );
    assert.equal(ytdlpExplicitRes.ok, true);
    assert.equal(rpcCalls[5].params.p_max_attempts, 10);
  });

  const passed = results.filter((r) => r.ok).length;
  console.log(
    `\nSUMMARY: ${passed}/${results.length} Worker Jobs API unit tests passed.`
  );
}

run();
