/**
 * Milestone 3.5D Stage 2B — Step 2 Route Tests
 * Target: `POST /api/studio/ai-text/manual-fallback`
 *
 * Verifies all 13 mandatory route security, validation, delegation, and error
 * mapping requirements 100% offline with mocked runner & auth dependencies.
 *
 * Run from `web/`:
 *   node tests/stage2b-step2-manual-fallback-route.test.mjs
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
    return new MockNextResponse(null, { status: 307, headers: { location: String(url) } });
  }
}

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

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const EPISODE_ID = "22222222-2222-4222-8222-222222222222";
const ATTEMPT_ID = "33333333-3333-4333-8333-333333333333";
const VALID_CEO_TOKEN = "valid-ceo-session-token-stage2b-step2";
const WORKER_TOKEN = "worker-bearer-token-super-secret-0123456789";

function makeRequest({
  rawBody = undefined,
  body = undefined,
  cookieToken = VALID_CEO_TOKEN,
  authorization = undefined,
  contentType = "application/json",
  signal = undefined,
} = {}) {
  const headers = new Headers();
  if (contentType !== null) headers.set("content-type", contentType);
  if (authorization) headers.set("authorization", authorization);
  const textPayload =
    rawBody !== undefined ? rawBody : JSON.stringify(body ?? {});
  return {
    headers,
    signal: signal ?? new AbortController().signal,
    cookies: {
      get: (name) =>
        name === "curiohouse_ceo_session" && cookieToken
          ? { name, value: cookieToken }
          : undefined,
    },
    text: async () => textPayload,
    json: async () => JSON.parse(textPayload),
  };
}

function makeHarness({
  isAuthenticated = true,
  rateLimitAllowed = true,
  hasDbEnv = true,
  runnerImpl = null,
} = {}) {
  const runnerCalls = [];
  const defaultRunner = async (params, deps) => {
    runnerCalls.push({ params, deps });
    return {
      ok: true,
      httpStatus: 200,
      idempotent_replay: false,
      attempt_id: ATTEMPT_ID,
      job_id: params.jobId,
      episode_id: EPISODE_ID,
      agent_id: "rohan",
      attempt_number: 1,
      fallback_count: 1,
      fencing_token: 10,
      status: "completed",
      job_status: "completed",
      episode_status: "waiting_script_approval",
      provider_used: "gemini",
      attempts: [{ provider: "gemini", model: "gemini-2.5-flash", ok: true, statusCode: 200, latencyMs: 120 }],
    };
  };

  const overrides = {
    "next/server": { NextResponse: MockNextResponse },
    "@/lib/auth": {
      SESSION_COOKIE_NAME: "curiohouse_ceo_session",
      verifySessionToken: async (token) =>
        Boolean(isAuthenticated && token === VALID_CEO_TOKEN),
    },
    "@/lib/ai/rate-limit": {
      deriveAiRateLimitKey: (token) => `key:${token.slice(0, 8)}`,
      consumeAiRateLimit: () =>
        rateLimitAllowed
          ? { allowed: true, remaining: 5, retryAfterSeconds: 0 }
          : { allowed: false, remaining: 0, retryAfterSeconds: 42 },
    },
    "@/lib/supabase/server": {
      getSupabaseEnvStatus: () => ({
        hasUrl: hasDbEnv,
        hasAnonKey: hasDbEnv,
        hasServerSecretKey: hasDbEnv,
        secretKeySource: hasDbEnv ? "SUPABASE_SECRET_KEY" : "none",
      }),
    },
    "@/lib/ai/manual-fallback-runner": {
      runManualFallbackAttempt: runnerImpl
        ? async (params, deps) => {
            runnerCalls.push({ params, deps });
            return runnerImpl(params, deps);
          }
        : defaultRunner,
    },
  };

  const route = loadTsModule(
    path.join(SRC_ROOT, "app/api/studio/ai-text/manual-fallback/route.ts"),
    overrides,
    new Map()
  );
  return { route, runnerCalls };
}

function makeValidBody(overrides = {}) {
  return {
    job_id: JOB_ID,
    idempotency_key: "idem-route-000001",
    ceo_fallback_approved: true,
    reason: "Worker lokal gagal; CEO menyetujui fallback manual.",
    ...overrides,
  };
}

const results = [];
async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

await runTest(
  "1. Auth & Method boundary: rejects unauthenticated / Worker Bearer token (401) and exports POST only",
  async () => {
    const { route, runnerCalls } = makeHarness();
    assert.equal(typeof route.POST, "function");
    assert.equal(route.GET, undefined);
    assert.equal(route.PUT, undefined);
    assert.equal(route.DELETE, undefined);
    assert.equal(route.PATCH, undefined);
    assert.equal(route.maxDuration, 60);

    // No cookie
    const res1 = await route.POST(makeRequest({ body: makeValidBody(), cookieToken: "" }));
    assert.equal(res1.status, 401);
    assert.equal(res1.headers.get("cache-control"), "no-store, no-cache, must-revalidate");

    // Worker Bearer token without CEO cookie -> MUST be rejected 401
    const res2 = await route.POST(
      makeRequest({
        body: makeValidBody(),
        cookieToken: "",
        authorization: `Bearer ${WORKER_TOKEN}`,
      })
    );
    assert.equal(res2.status, 401);
    assert.equal(runnerCalls.length, 0);
  }
);

await runTest(
  "2. Rate limit (429 + Retry-After) & missing DB env (503)",
  async () => {
    const hRl = makeHarness({ rateLimitAllowed: false });
    const resRl = await hRl.route.POST(makeRequest({ body: makeValidBody() }));
    assert.equal(resRl.status, 429);
    assert.equal(resRl.headers.get("retry-after"), "42");
    assert.equal((await resRl.json()).code, "RATE_LIMITED");
    assert.equal(hRl.runnerCalls.length, 0);

    const hEnv = makeHarness({ hasDbEnv: false });
    const resEnv = await hEnv.route.POST(makeRequest({ body: makeValidBody() }));
    assert.equal(resEnv.status, 503);
    assert.equal((await resEnv.json()).code, "SERVICE_UNAVAILABLE");
    assert.equal(hEnv.runnerCalls.length, 0);
  }
);

await runTest(
  "3. Content-Type (415), >16KB body (413), invalid JSON & non-object payloads (400)",
  async () => {
    const { route, runnerCalls } = makeHarness();

    const resCt = await route.POST(
      makeRequest({ body: makeValidBody(), contentType: "text/plain" })
    );
    assert.equal(resCt.status, 415);

    const bigReason = "x".repeat(17 * 1024);
    const resBig = await route.POST(
      makeRequest({ body: makeValidBody({ reason: bigReason }) })
    );
    assert.equal(resBig.status, 413);

    for (const badRaw of ["{invalid json", "[]", "null", '"hello"', "123"]) {
      const resBad = await route.POST(makeRequest({ rawBody: badRaw }));
      assert.equal(resBad.status, 400);
      assert.equal((await resBad.json()).code, "BAD_REQUEST");
    }
    assert.equal(runnerCalls.length, 0);
  }
);

await runTest(
  "4. Strict allowlist: rejects unknown & server-owned fields (ceo_session_ref, prompt, model, providers, timeout_ms, config_snapshot_json)",
  async () => {
    const { route, runnerCalls } = makeHarness();
    const forbiddenExamples = [
      { ceo_session_ref: "ceo:forged" },
      { prompt: "override prompt" },
      { system_prompt: "override" },
      { model: "gpt-4o" },
      { providers: ["gemini"] },
      { timeout_ms: 999999 },
      { config_snapshot_json: {} },
      { fencing_token: 99 },
      { unknown_extra_field: true },
    ];

    for (const extra of forbiddenExamples) {
      const res = await route.POST(
        makeRequest({ body: { ...makeValidBody(), ...extra } })
      );
      assert.equal(res.status, 400, `Expected 400 for ${Object.keys(extra)[0]}`);
      assert.equal((await res.json()).code, "BAD_REQUEST");
    }
    assert.equal(runnerCalls.length, 0);
  }
);

await runTest(
  "5. Approval & field validation: rejects missing/false ceo_fallback_approved, short/multiline idempotency_key, invalid UUID",
  async () => {
    const { route, runnerCalls } = makeHarness();

    // Missing ceo_fallback_approved -> 400
    const noApproval = makeValidBody();
    delete noApproval.ceo_fallback_approved;
    assert.equal((await route.POST(makeRequest({ body: noApproval }))).status, 400);

    // ceo_fallback_approved: false -> 409 CONFLICT_CEO_APPROVAL_REQUIRED
    const resFalse = await route.POST(
      makeRequest({ body: makeValidBody({ ceo_fallback_approved: false }) })
    );
    assert.equal(resFalse.status, 409);
    assert.equal((await resFalse.json()).code, "CONFLICT_CEO_APPROVAL_REQUIRED");

    // Short / multiline idempotency_key -> 400
    assert.equal(
      (await route.POST(makeRequest({ body: makeValidBody({ idempotency_key: "short" }) }))).status,
      400
    );
    assert.equal(
      (await route.POST(makeRequest({ body: makeValidBody({ idempotency_key: "idem-line1\nline2" }) }))).status,
      400
    );

    // Bad UUID -> 400
    assert.equal(
      (await route.POST(makeRequest({ body: makeValidBody({ job_id: "not-a-uuid" }) }))).status,
      400
    );
    assert.equal(runnerCalls.length, 0);
  }
);

await runTest(
  "6. Delegation: derives SHA-256 ceo_session_ref server-side, forwards stable idempotency_key & request.signal, maps 200 OK",
  async () => {
    const ac = new AbortController();
    const { route, runnerCalls } = makeHarness();
    const res = await route.POST(
      makeRequest({ body: makeValidBody(), signal: ac.signal })
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store, no-cache, must-revalidate");
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.status, "completed");
    assert.equal(body.provider_used, "gemini");

    assert.equal(runnerCalls.length, 1);
    const expectedRef = `ceo:${createHash("sha256").update(VALID_CEO_TOKEN, "utf8").digest("hex").slice(0, 24)}`;
    assert.equal(runnerCalls[0].params.ceoSessionRef, expectedRef);
    assert.equal(runnerCalls[0].params.idempotencyKey, "idem-route-000001");
    assert.equal(runnerCalls[0].params.jobId, JOB_ID);
    assert.equal(runnerCalls[0].params.ceoFallbackApproved, true);
    assert.equal(runnerCalls[0].deps.signal, ac.signal);
    assert.ok(!JSON.stringify(body).includes(VALID_CEO_TOKEN));
  }
);

await runTest(
  "7. Error mapping: maps rpc_error (P0409), controlled_failure (draining 504), and unexpected throw (500) safely",
  async () => {
    // RPC conflict (M008 P0409) -> 409 CONFLICT_FALLBACK_LIMIT_REACHED
    const hRpc = makeHarness({
      runnerImpl: async () => ({
        ok: false,
        kind: "rpc_error",
        rpcError: { code: "P0409", message: "CONFLICT_FALLBACK_LIMIT_REACHED" },
        stage: "claim",
        attempts: [],
      }),
    });
    const resRpc = await hRpc.route.POST(makeRequest({ body: makeValidBody() }));
    assert.equal(resRpc.status, 409);
    assert.equal((await resRpc.json()).code, "CONFLICT_FALLBACK_LIMIT_REACHED");

    // Controlled failure (draining 504)
    const hDrain = makeHarness({
      runnerImpl: async () => ({
        ok: false,
        kind: "controlled_failure",
        httpStatus: 504,
        code: "PROVIDER_TIMEOUT",
        error: "Provider AI melebihi batas waktu.",
        attempt_id: ATTEMPT_ID,
        job_id: JOB_ID,
        attempt_number: 1,
        fallback_count: 1,
        attempt_status: "draining",
        provider_termination_state: "unconfirmed",
        drain_until: "2026-12-12T15:05:00.000Z",
        attempts: [{ provider: "gemini", model: "g", ok: false, reason: "timeout", latencyMs: 15000 }],
      }),
    });
    const resDrain = await hDrain.route.POST(makeRequest({ body: makeValidBody() }));
    assert.equal(resDrain.status, 504);
    const drainJson = await resDrain.json();
    assert.equal(drainJson.attempt_status, "draining");
    assert.equal(drainJson.drain_until, "2026-12-12T15:05:00.000Z");

    // Unexpected throw -> 500 without leaking raw message
    const hThrow = makeHarness({
      runnerImpl: async () => {
        throw new Error("INTERNAL_SECRET_KEY_LEAK");
      },
    });
    const resThrow = await hThrow.route.POST(makeRequest({ body: makeValidBody() }));
    assert.equal(resThrow.status, 500);
    const throwJson = await resThrow.json();
    assert.equal(throwJson.code, "INTERNAL_ERROR");
    assert.ok(!JSON.stringify(throwJson).includes("INTERNAL_SECRET_KEY_LEAK"));
  }
);

await runTest(
  "8. Static boundary check: route has ZERO direct DB writes and ZERO direct provider/router imports",
  async () => {
    const src = fs.readFileSync(
      path.join(SRC_ROOT, "app/api/studio/ai-text/manual-fallback/route.ts"),
      "utf8"
    );
    assert.ok(!src.includes("createSupabaseAdminClient"));
    assert.ok(!src.includes("@/lib/ai/router"));
    assert.ok(!src.includes("@/lib/ai/providers/"));
    assert.ok(!/\.from\s*\(/.test(src));
    assert.ok(!/\.rpc\s*\(/.test(src));
  }
);

const failed = results.filter((r) => !r.ok);
console.log(
  `\nSummary: ${results.length - failed.length} passed, ${failed.length} failed (total ${results.length})`
);
if (failed.length > 0) process.exit(1);
