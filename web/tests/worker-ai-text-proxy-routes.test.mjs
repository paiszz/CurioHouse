/**
 * Milestone 3.5C Step 2 — Offline Production Route Tests for all 7 Worker Proxy API Routes:
 * 1. POST /api/worker/ai-text/claim
 * 2. POST /api/worker/ai-text/heartbeat
 * 3. POST /api/worker/ai-text/complete
 * 4. POST /api/worker/ai-text/fail
 * 5. POST /api/worker/quarantine
 * 6. GET  /api/worker/finalization-status
 * 7. POST /api/worker/presence
 *
 * 100% offline: executes real production route handlers with mocked Supabase RPC.
 * Run from `web/`:
 *   node tests/worker-ai-text-proxy-routes.test.mjs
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

const VALID_TOKEN = "curiohouse_worker_step2_secret_0123456789abcdef";
const WRONG_TOKEN = "curiohouse_worker_step2_secret_0123456789abcdeX";
const JOB_ID = "11111111-1111-4111-8111-111111111111";
const EPISODE_ID = "22222222-2222-4222-8222-222222222222";
const QUARANTINE_ID = "33333333-3333-4333-8333-333333333333";

function makeRouteHarness({
  rpcImpl = async () => ({ data: null, error: null }),
  fromImpl = null,
  hasDbEnv = true,
} = {}) {
  const rpcCalls = [];
  const mockSupabaseServer = {
    getSupabaseEnvStatus: () => ({
      hasUrl: hasDbEnv,
      hasAnonKey: hasDbEnv,
      hasServerSecretKey: hasDbEnv,
      secretKeySource: hasDbEnv ? "SUPABASE_SECRET_KEY" : "none",
    }),
    createSupabaseAdminClient: () => ({
      from: (table) => {
        if (fromImpl) {
          return fromImpl(table);
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: JOB_ID,
                  job_type: "ai_text",
                  payload_json: { agent_id: "nolan" },
                  config_snapshot_json: {
                    agent_id: "nolan",
                    channel_slug: "distriklol",
                    validation_options: {
                      existingIdeaTitles: [],
                      hasProvidedSource: false,
                    },
                    domain_context: {
                      channel_slug: "distriklol",
                      has_provided_source: false,
                    },
                  },
                },
                error: null,
              }),
            }),
          }),
        };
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
  const loadRoute = (rel) =>
    loadTsModule(path.join(SRC_ROOT, "app/api/worker", rel), overrides, cache);

  return {
    rpcCalls,
    claimRoute: loadRoute("ai-text/claim/route.ts"),
    heartbeatRoute: loadRoute("ai-text/heartbeat/route.ts"),
    completeRoute: loadRoute("ai-text/complete/route.ts"),
    failRoute: loadRoute("ai-text/fail/route.ts"),
    quarantineRoute: loadRoute("quarantine/route.ts"),
    finalizationRoute: loadRoute("finalization-status/route.ts"),
    presenceRoute: loadRoute("presence/route.ts"),
  };
}

function makeJsonReq(
  pathname,
  body,
  { authorization, cookie, contentType = "application/json", malformedJson = false } = {}
) {
  const headers = new Headers();
  if (contentType !== null) {
    headers.set("content-type", contentType);
  }
  if (authorization !== undefined) {
    headers.set("authorization", authorization);
  }
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  return {
    url: `https://studio.example.test${pathname}`,
    nextUrl: new URL(`https://studio.example.test${pathname}`),
    headers,
    json: async () => {
      if (malformedJson) throw new SyntaxError("Unexpected token");
      return body;
    },
  };
}

function makeGetReq(pathnameWithQuery, { authorization, cookie } = {}) {
  const headers = new Headers();
  if (authorization !== undefined) {
    headers.set("authorization", authorization);
  }
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  return {
    url: `https://studio.example.test${pathnameWithQuery}`,
    nextUrl: new URL(`https://studio.example.test${pathnameWithQuery}`),
    headers,
  };
}

async function withWorkerToken(token, fn) {
  const prev = process.env.WORKER_API_TOKEN;
  if (token === undefined) {
    delete process.env.WORKER_API_TOKEN;
  } else {
    process.env.WORKER_API_TOKEN = token;
  }
  try {
    return await fn();
  } finally {
    if (prev === undefined) {
      delete process.env.WORKER_API_TOKEN;
    } else {
      process.env.WORKER_API_TOKEN = prev;
    }
  }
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
  // -------------------------------------------------------------------------
  // 1. Defense-in-depth Auth on ALL 7 Route Handlers
  // -------------------------------------------------------------------------
  await test("1. All 7 routes enforce independent Bearer auth (reject missing, wrong, malformed, CEO-cookie-only) & no-store", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      const h = makeRouteHarness();
      const invokers = [
        ["claim", (opts) => h.claimRoute.POST(makeJsonReq("/api/worker/ai-text/claim", { worker_id: "w1" }, opts))],
        ["heartbeat", (opts) => h.heartbeatRoute.POST(makeJsonReq("/api/worker/ai-text/heartbeat", {}, opts))],
        ["complete", (opts) => h.completeRoute.POST(makeJsonReq("/api/worker/ai-text/complete", {}, opts))],
        ["fail", (opts) => h.failRoute.POST(makeJsonReq("/api/worker/ai-text/fail", {}, opts))],
        ["quarantine", (opts) => h.quarantineRoute.POST(makeJsonReq("/api/worker/quarantine", {}, opts))],
        ["finalization", (opts) => h.finalizationRoute.GET(makeGetReq(`/api/worker/finalization-status?job_id=${JOB_ID}&worker_id=w1&fencing_token=1`, opts))],
        ["presence", (opts) => h.presenceRoute.POST(makeJsonReq("/api/worker/presence", { worker_id: "w1" }, opts))],
      ];

      for (const [label, invoke] of invokers) {
        for (const badOpts of [
          {},
          { authorization: `Bearer ${WRONG_TOKEN}` },
          { authorization: `Basic ${VALID_TOKEN}` },
          { cookie: "curiohouse_session=fake.ceo.cookie" },
        ]) {
          const res = await invoke(badOpts);
          assert.equal(res.status, 401, `${label} must return 401`);
          assert.equal(
            res.headers.get("cache-control"),
            "no-store, no-cache, must-revalidate"
          );
          const json = await res.json();
          assert.equal(json.ok, false);
          assert.equal(json.code, "UNAUTHORIZED");
          assert.equal(JSON.stringify(json).includes(VALID_TOKEN), false);
          assert.equal(JSON.stringify(json).includes(WRONG_TOKEN), false);
        }
      }
      assert.equal(h.rpcCalls.length, 0);
    });
  });

  // -------------------------------------------------------------------------
  // 2. POST /api/worker/ai-text/claim
  // -------------------------------------------------------------------------
  await test("2. claim: valid claim returns { ok: true, job }, empty queue returns job: null, rejects render/audio/yt_dlp", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      const sampleJob = {
        id: JOB_ID,
        episode_id: EPISODE_ID,
        channel_slug: "distriklol",
        job_type: "ai_text",
        status: "running",
        fencing_token: 7,
        lease_expires_at: "2026-12-12T12:00:00Z",
        config_snapshot_json: { agent_id: "nolan", prompt: "test" },
      };
      let nextData = sampleJob;
      const h = makeRouteHarness({
        rpcImpl: async () => ({ data: nextData, error: null }),
      });

      // Valid claim
      const res1 = await h.claimRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/claim",
          { worker_id: "worker-1", job_types: ["ai_text"], lease_ttl_seconds: 90 },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(res1.status, 200);
      const body1 = await res1.json();
      assert.equal(body1.ok, true);
      assert.deepEqual(body1.job, sampleJob);
      assert.equal(h.rpcCalls[0].fnName, "worker_claim_heavy_job");
      assert.deepEqual(h.rpcCalls[0].params, {
        p_worker_id: "worker-1",
        p_job_types: ["ai_text"],
        p_lease_ttl_seconds: 90,
      });

      // Empty queue -> job: null
      nextData = null;
      const resEmpty = await h.claimRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/claim",
          { worker_id: "worker-1" },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resEmpty.status, 200);
      assert.deepEqual(await resEmpty.json(), { ok: true, job: null });

      // Reject non-ai_text job_types (render, audio, yt_dlp)
      for (const badTypes of [["render"], ["ai_text", "render"], ["audio"], ["yt_dlp"], []]) {
        const resBad = await h.claimRoute.POST(
          makeJsonReq(
            "/api/worker/ai-text/claim",
            { worker_id: "worker-1", job_types: badTypes },
            { authorization: `Bearer ${VALID_TOKEN}` }
          )
        );
        assert.equal(resBad.status, 400, `claim must reject ${JSON.stringify(badTypes)}`);
      }

      // Reject invalid TTL
      const resBadTtl = await h.claimRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/claim",
          { worker_id: "worker-1", lease_ttl_seconds: 10 },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resBadTtl.status, 400);

      // Map CONFLICT_RESOURCE_QUARANTINED -> 409
      const hQ = makeRouteHarness({
        rpcImpl: async () => ({
          data: null,
          error: { code: "P0409", message: "CONFLICT_RESOURCE_QUARANTINED" },
        }),
      });
      const resQ = await hQ.claimRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/claim",
          { worker_id: "worker-1" },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resQ.status, 409);
      assert.equal((await resQ.json()).code, "CONFLICT_RESOURCE_QUARANTINED");
    });
  });

  // -------------------------------------------------------------------------
  // 3. POST /api/worker/ai-text/heartbeat
  // -------------------------------------------------------------------------
  await test("3. heartbeat: renews via worker_heartbeat_heavy_job, rejects stale fencing token (409) & invalid args (400)", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      const h = makeRouteHarness({
        rpcImpl: async () => ({
          data: {
            job_id: JOB_ID,
            status: "running",
            fencing_token: 7,
            heartbeat_at: "2026-12-12T12:00:10Z",
            lease_expires_at: "2026-12-12T12:01:40Z",
            locked_by: "worker-1",
          },
          error: null,
        }),
      });

      const resOk = await h.heartbeatRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/heartbeat",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            lease_ttl_seconds: 90,
            log_line: "still generating",
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resOk.status, 200);
      const bodyOk = await resOk.json();
      assert.equal(bodyOk.ok, true);
      assert.equal(bodyOk.lease_expires_at, "2026-12-12T12:01:40Z");
      assert.equal(h.rpcCalls[0].fnName, "worker_heartbeat_heavy_job");

      // Invalid fencing token (0 or negative) -> 400 without RPC
      const resBad = await h.heartbeatRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/heartbeat",
          { job_id: JOB_ID, worker_id: "worker-1", fencing_token: 0 },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resBad.status, 400);
      assert.equal(h.rpcCalls.length, 1);

      // Stale fencing token / expired lease -> 409 CONFLICT_STALE_FENCING_TOKEN (no lease_expires_at)
      const hStale = makeRouteHarness({
        rpcImpl: async () => ({
          data: null,
          error: { code: "P0409", message: "CONFLICT_STALE_FENCING_TOKEN" },
        }),
      });
      const resStale = await hStale.heartbeatRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/heartbeat",
          { job_id: JOB_ID, worker_id: "worker-1", fencing_token: 5 },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resStale.status, 409);
      const staleJson = await resStale.json();
      assert.equal(staleJson.code, "CONFLICT_STALE_FENCING_TOKEN");
      assert.equal(staleJson.lease_expires_at, undefined);
    });
  });

  // -------------------------------------------------------------------------
  // 4. POST /api/worker/ai-text/complete
  // -------------------------------------------------------------------------
  await test("4. complete: rejects process_confirmed_stopped=false (409), invalid args (400), invalid output (400), and calls worker_complete_ai_text_job_atomic", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      const h = makeRouteHarness();

      // process_confirmed_stopped=false -> strictly rejected 409
      const resUnstopped = await h.completeRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            result_json: { ideas: [] },
            process_confirmed_stopped: false,
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resUnstopped.status, 409);
      assert.equal((await resUnstopped.json()).code, "CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED");

      // Invalid provider -> 400
      const resBadProv = await h.completeRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            result_json: { ideas: [] },
            process_confirmed_stopped: true,
            provider_used: "unknown_llm",
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resBadProv.status, 400);

      // Invalid agent output -> 400 VALIDATION_FAILED (zero RPC call)
      const resInvalidOutput = await h.completeRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            result_json: { ideas: [] },
            process_confirmed_stopped: true,
            provider_used: "antigravity_cli",
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resInvalidOutput.status, 400);
      assert.equal((await resInvalidOutput.json()).code, "VALIDATION_FAILED");
      assert.equal(h.rpcCalls.length, 0);

      // Valid Nolan output -> calls Migration 007 worker_complete_ai_text_job_atomic
      const hAtomic = makeRouteHarness({
        rpcImpl: async (fnName, params) => ({
          data: {
            job_id: params.p_job_id,
            episode_id: EPISODE_ID,
            job_type: "ai_text",
            agent_id: "nolan",
            status: "completed",
            episode_status: "researching",
            ideas_inserted: 3,
            fencing_token: params.p_fencing_token,
            provider_used: params.p_provider_used,
            resource_status: "free",
            idempotent_replay: false,
          },
          error: null,
        }),
      });
      const validNolanIdeas = [1, 2, 3].map((i) => ({
        title: `Ide Absurd ${i}`,
        summary: `Ringkasan ide ${i}`,
        sourceReference: null,
        relevanceReason: "Cocok dengan Distriklol",
        duplicateCheck: {
          normalizedTitle: `ide absurd ${i}`,
          isPotentialDuplicate: false,
          matchedExistingTitle: null,
          duplicateReason: null,
        },
      }));
      const resOk = await hAtomic.completeRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/complete",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            result_json: { agent_id: "nolan", output: { ideas: validNolanIdeas } },
            process_confirmed_stopped: true,
            provider_used: "antigravity_cli",
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resOk.status, 200);
      const okBody = await resOk.json();
      assert.equal(okBody.ok, true);
      assert.equal(okBody.status, "completed");
      assert.equal(okBody.ideas_inserted, 3);
      assert.equal(hAtomic.rpcCalls.length, 1);
      assert.equal(hAtomic.rpcCalls[0].fnName, "worker_complete_ai_text_job_atomic");
      assert.equal(hAtomic.rpcCalls[0].params.p_process_confirmed_stopped, true);
    });
  });

  // -------------------------------------------------------------------------
  // 5. POST /api/worker/ai-text/fail
  // -------------------------------------------------------------------------
  await test("5. fail: enforces validation_failed => retryable=false (0 retry), preserves idempotent replay & fencing conflicts", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      const h = makeRouteHarness({
        rpcImpl: async (_fn, params) => ({
          data: {
            job_id: params.p_job_id,
            status: params.p_retryable ? "queued" : "failed",
            fencing_token: params.p_fencing_token,
            resource_status: "free",
            idempotent_replay: true,
          },
          error: null,
        }),
      });

      // Even if caller passes retryable: true with validation_failed, server MUST force p_retryable: false
      const resVal = await h.failRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/fail",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            error: "schema mismatch",
            error_code: "VALIDATION_FAILED",
            retryable: true,
            process_confirmed_stopped: true,
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resVal.status, 200);
      const bodyVal = await resVal.json();
      assert.equal(bodyVal.status, "failed");
      assert.equal(bodyVal.idempotent_replay, true);
      assert.equal(h.rpcCalls[0].fnName, "worker_fail_heavy_job");
      assert.equal(h.rpcCalls[0].params.p_error_code, "validation_failed");
      assert.equal(h.rpcCalls[0].params.p_retryable, false);

      // Stale fencing token -> 409
      const hStale = makeRouteHarness({
        rpcImpl: async () => ({
          data: null,
          error: { code: "P0409", message: "CONFLICT_ALREADY_FINALIZED" },
        }),
      });
      const resConflict = await hStale.failRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/fail",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            error: "boom",
            retryable: false,
            process_confirmed_stopped: true,
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resConflict.status, 409);
      assert.equal((await resConflict.json()).code, "CONFLICT_ALREADY_FINALIZED");
    });
  });

  // -------------------------------------------------------------------------
  // 6. POST /api/worker/quarantine
  // -------------------------------------------------------------------------
  await test("6. quarantine: calls worker_report_quarantine, returns active identity/epoch, rejects clear attempts (403) & negative token (400)", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      const h = makeRouteHarness({
        rpcImpl: async () => ({
          data: {
            accepted: true,
            already_quarantined: false,
            code: "QUARANTINE_ENTERED",
            active_quarantine_id: QUARANTINE_ID,
            active_quarantine_epoch: 2,
            resource_status: "quarantined",
          },
          error: null,
        }),
      });

      const resOk = await h.quarantineRoute.POST(
        makeJsonReq(
          "/api/worker/quarantine",
          {
            worker_id: "worker-1",
            quarantine_id: QUARANTINE_ID,
            reason: "WAIT_ABANDONED detected",
            fencing_token: 7,
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resOk.status, 200);
      const bodyOk = await resOk.json();
      assert.equal(bodyOk.active_quarantine_id, QUARANTINE_ID);
      assert.equal(bodyOk.active_quarantine_epoch, 2);
      assert.equal(h.rpcCalls[0].fnName, "worker_report_quarantine");

      // Worker trying to clear quarantine -> 403 FORBIDDEN
      const resClear = await h.quarantineRoute.POST(
        makeJsonReq(
          "/api/worker/quarantine",
          {
            worker_id: "worker-1",
            quarantine_id: QUARANTINE_ID,
            reason: "trying to clear",
            action: "clear",
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resClear.status, 403);
      assert.equal((await resClear.json()).code, "FORBIDDEN");

      // Negative fencing_token -> 400
      const resNeg = await h.quarantineRoute.POST(
        makeJsonReq(
          "/api/worker/quarantine",
          {
            worker_id: "worker-1",
            quarantine_id: QUARANTINE_ID,
            reason: "bad token",
            fencing_token: -1,
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resNeg.status, 400);

      // Already cleared ID replay -> 409 CONFLICT_ALREADY_CLEARED_QUARANTINE_ID
      const hCleared = makeRouteHarness({
        rpcImpl: async () => ({
          data: null,
          error: { code: "P0409", message: "CONFLICT_ALREADY_CLEARED_QUARANTINE_ID" },
        }),
      });
      const resReplay = await hCleared.quarantineRoute.POST(
        makeJsonReq(
          "/api/worker/quarantine",
          {
            worker_id: "worker-1",
            quarantine_id: QUARANTINE_ID,
            reason: "old id",
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resReplay.status, 409);
      assert.equal((await resReplay.json()).code, "CONFLICT_ALREADY_CLEARED_QUARANTINE_ID");
    });
  });

  // -------------------------------------------------------------------------
  // 7. GET /api/worker/finalization-status
  // -------------------------------------------------------------------------
  await test("7. finalization-status: calls worker_get_job_finalization_status, preserves anti-enumeration & validates query params", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      const h = makeRouteHarness({
        rpcImpl: async (_fn, params) => {
          if (params.p_worker_id === "worker-owner" && params.p_fencing_token === 7) {
            return {
              data: {
                status: "finalized_match",
                finalized_outcome: "completed",
                resource_status: "free",
              },
              error: null,
            };
          }
          return {
            data: {
              status: "not_found_or_mismatch",
              finalized_outcome: null,
              resource_status: null,
            },
            error: null,
          };
        },
      });

      const resOwner = await h.finalizationRoute.GET(
        makeGetReq(
          `/api/worker/finalization-status?job_id=${JOB_ID}&worker_id=worker-owner&fencing_token=7`,
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resOwner.status, 200);
      assert.deepEqual(await resOwner.json(), {
        ok: true,
        status: "finalized_match",
        finalized_outcome: "completed",
        resource_status: "free",
      });

      // Another worker cannot enumerate job details
      const resOther = await h.finalizationRoute.GET(
        makeGetReq(
          `/api/worker/finalization-status?job_id=${JOB_ID}&worker_id=worker-other&fencing_token=7`,
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resOther.status, 200);
      assert.deepEqual(await resOther.json(), {
        ok: true,
        status: "not_found_or_mismatch",
        finalized_outcome: null,
        resource_status: null,
      });

      // Invalid query params -> 400
      for (const badQ of [
        `/api/worker/finalization-status?job_id=not-a-uuid&worker_id=w1&fencing_token=1`,
        `/api/worker/finalization-status?job_id=${JOB_ID}&worker_id=w1&fencing_token=0`,
        `/api/worker/finalization-status?job_id=${JOB_ID}&worker_id=w1&fencing_token=-5`,
        `/api/worker/finalization-status?job_id=${JOB_ID}&worker_id=&fencing_token=1`,
      ]) {
        const resBad = await h.finalizationRoute.GET(
          makeGetReq(badQ, { authorization: `Bearer ${VALID_TOKEN}` })
        );
        assert.equal(resBad.status, 400, `Expected 400 for ${badQ}`);
      }
    });
  });

  // -------------------------------------------------------------------------
  // 8. POST /api/worker/presence
  // -------------------------------------------------------------------------
  await test("8. presence: validates input strictly and calls Migration 007 worker_report_presence", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      const h = makeRouteHarness({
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

      const resBad = await h.presenceRoute.POST(
        makeJsonReq(
          "/api/worker/presence",
          { worker_id: "worker-1", status: "invalid_status" },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resBad.status, 400);

      const resValid = await h.presenceRoute.POST(
        makeJsonReq(
          "/api/worker/presence",
          { worker_id: "worker-1", status: "online", quarantined: false },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resValid.status, 200);
      const body = await resValid.json();
      assert.equal(body.ok, true);
      assert.equal(body.worker_id, "worker-1");
      assert.equal(body.offline_threshold_seconds, 90);
      assert.equal(h.rpcCalls.length, 1);
      assert.equal(h.rpcCalls[0].fnName, "worker_report_presence");
      assert.deepEqual(h.rpcCalls[0].params, {
        p_worker_id: "worker-1",
        p_status: "online",
        p_quarantined: false,
      });
    });
  });

  // -------------------------------------------------------------------------
  // 9. M-01: Multiline diagnostic normalization & strict identifier rejection
  // -------------------------------------------------------------------------
  await test("9. M-01: multiline diagnostic fields (error, reason, log_line) normalize LF/CRLF, reject NUL & >500, identifiers still reject newlines", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      const h = makeRouteHarness({
        rpcImpl: async (fnName, params) => {
          if (fnName === "worker_fail_heavy_job") {
            return { data: { job_id: params.p_job_id, status: "queued" }, error: null };
          }
          if (fnName === "worker_report_quarantine") {
            return {
              data: {
                accepted: true,
                active_quarantine_id: QUARANTINE_ID,
                active_quarantine_epoch: 1,
                resource_status: "quarantined",
              },
              error: null,
            };
          }
          if (fnName === "worker_heartbeat_heavy_job") {
            return {
              data: {
                job_id: params.p_job_id,
                status: "running",
                lease_expires_at: "2026-12-12T12:01:40Z",
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      });

      // Multiline error + CRLF log_line on fail
      const resFail = await h.failRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/fail",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            error: "Line 1\r\nLine 2\nLine 3\rLine 4",
            error_code: "retryable_error",
            retryable: true,
            process_confirmed_stopped: true,
            log_line: "trace line A\r\ntrace line B",
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resFail.status, 200);
      assert.equal(h.rpcCalls[0].params.p_error, "Line 1 Line 2 Line 3 Line 4");
      assert.equal(h.rpcCalls[0].params.p_log_line, "trace line A trace line B");
      // Also verifies non-validation_failed preserves retryable: true
      assert.equal(h.rpcCalls[0].params.p_retryable, true);

      // Multiline reason on quarantine
      const resQ = await h.quarantineRoute.POST(
        makeJsonReq(
          "/api/worker/quarantine",
          {
            worker_id: "worker-1",
            quarantine_id: QUARANTINE_ID,
            reason: "WAIT_ABANDONED\r\nprevious worker crashed\npid unknown",
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resQ.status, 200);
      assert.equal(
        h.rpcCalls[1].params.p_reason,
        "WAIT_ABANDONED previous worker crashed pid unknown"
      );

      // Multiline log_line on heartbeat
      const resHb = await h.heartbeatRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/heartbeat",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            log_line: "hb tick 1\nhb tick 2",
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resHb.status, 200);
      assert.equal(h.rpcCalls[2].params.p_log_line, "hb tick 1 hb tick 2");

      // NUL byte still rejected on diagnostic fields
      const resNul = await h.failRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/fail",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            error: "bad\0byte",
            retryable: false,
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resNul.status, 400);

      // Max length (> 500) still rejected AFTER normalization
      const resLong = await h.quarantineRoute.POST(
        makeJsonReq(
          "/api/worker/quarantine",
          {
            worker_id: "worker-1",
            quarantine_id: QUARANTINE_ID,
            reason: `${"a".repeat(250)}\r\n${"b".repeat(251)}`,
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resLong.status, 400);

      // Identifier fields (worker_id, error_code) MUST still reject newlines
      const resBadWorkerId = await h.claimRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/claim",
          { worker_id: "worker-1\ninjected" },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resBadWorkerId.status, 400);

      const resBadErrCode = await h.failRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/fail",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            error: "ok error",
            error_code: "bad\ncode",
            retryable: false,
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resBadErrCode.status, 400);
    });
  });

  // -------------------------------------------------------------------------
  // 10. L-01 & Additional Coverage: exact P0409 codes, 503, malformed JSON, 500
  // -------------------------------------------------------------------------
  await test("10. L-01 & error coverage: all Migration 006 P0409 codes, 503 env unavailable, malformed JSON (400), RPC throw & non-object (500)", async () => {
    await withWorkerToken(VALID_TOKEN, async () => {
      // Exact Migration 006 P0409 conflict codes (including _RPC suffixes)
      const alignedCodes = [
        "CONFLICT_STALE_FENCING_TOKEN",
        "CONFLICT_LEASE_LOST",
        "CONFLICT_RESOURCE_QUARANTINED",
        "CONFLICT_ALREADY_CLEARED_QUARANTINE_ID",
        "CONFLICT_ALREADY_FINALIZED",
        "CONFLICT_USE_HEAVY_CLAIM_RPC",
        "CONFLICT_USE_HEAVY_HEARTBEAT_RPC",
        "CONFLICT_USE_HEAVY_COMPLETE_RPC",
        "CONFLICT_USE_HEAVY_FAIL_RPC",
      ];
      for (const expectedCode of alignedCodes) {
        const hCode = makeRouteHarness({
          rpcImpl: async () => ({
            data: null,
            error: { code: "P0409", message: expectedCode },
          }),
        });
        const res = await hCode.claimRoute.POST(
          makeJsonReq(
            "/api/worker/ai-text/claim",
            { worker_id: "worker-1" },
            { authorization: `Bearer ${VALID_TOKEN}` }
          )
        );
        assert.equal(res.status, 409);
        assert.equal((await res.json()).code, expectedCode);
      }

      // DB unavailable -> 503 SERVICE_UNAVAILABLE
      const hNoDb = makeRouteHarness({ hasDbEnv: false });
      const res503 = await hNoDb.claimRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/claim",
          { worker_id: "worker-1" },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(res503.status, 503);
      assert.equal((await res503.json()).code, "SERVICE_UNAVAILABLE");

      // Malformed JSON -> 400 BAD_REQUEST
      const hOk = makeRouteHarness();
      const resMalformed = await hOk.heartbeatRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/heartbeat",
          null,
          { authorization: `Bearer ${VALID_TOKEN}`, malformedJson: true }
        )
      );
      assert.equal(resMalformed.status, 400);
      assert.equal((await resMalformed.json()).code, "BAD_REQUEST");

      // Unexpected RPC exception -> 500 INTERNAL_ERROR without secret leakage
      const hThrow = makeRouteHarness({
        rpcImpl: async () => {
          throw new Error(`db crashed with ${VALID_TOKEN}`);
        },
      });
      const res500 = await hThrow.failRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/fail",
          {
            job_id: JOB_ID,
            worker_id: "worker-1",
            fencing_token: 7,
            error: "boom",
            retryable: false,
          },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(res500.status, 500);
      const body500 = await res500.json();
      assert.equal(body500.code, "INTERNAL_ERROR");
      assert.equal(JSON.stringify(body500).includes(VALID_TOKEN), false);

      // Non-object RPC return -> 500 INTERNAL_ERROR
      const hNonObj = makeRouteHarness({
        rpcImpl: async () => ({ data: "not-an-object", error: null }),
      });
      const resNonObj = await hNonObj.heartbeatRoute.POST(
        makeJsonReq(
          "/api/worker/ai-text/heartbeat",
          { job_id: JOB_ID, worker_id: "worker-1", fencing_token: 7 },
          { authorization: `Bearer ${VALID_TOKEN}` }
        )
      );
      assert.equal(resNonObj.status, 500);
      assert.equal((await resNonObj.json()).code, "INTERNAL_ERROR");
    });
  });

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${results.length})`);
}

run();
