/**
 * Milestone 3.5D Stage 2B — Step 2 Route Tests
 * Target: `POST /api/studio/ai-text/manual-fallback/recover`
 *
 * Verifies all 8 mandatory recovery route security, validation, delegation,
 * fail-closed error handling, and isolation requirements 100% offline.
 *
 * Run from `web/`:
 *   node tests/stage2b-step2-manual-fallback-recover-route.test.mjs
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

const VALID_CEO_TOKEN = "valid-ceo-session-token-recover-step2";
const WORKER_TOKEN = "worker-bearer-token-super-secret-0123456789";

function makeRequest({
  rawBody = undefined,
  body = {},
  cookieToken = VALID_CEO_TOKEN,
  authorization = undefined,
  contentType = "application/json",
} = {}) {
  const headers = new Headers();
  if (contentType !== null) headers.set("content-type", contentType);
  if (authorization) headers.set("authorization", authorization);
  const textPayload = rawBody !== undefined ? rawBody : JSON.stringify(body);
  return {
    headers,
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
  recoverImpl = null,
} = {}) {
  let recoverCallCount = 0;
  const defaultRecover = async () => {
    recoverCallCount += 1;
    return {
      ok: true,
      recovered_count: 1,
      recovered_draining_count: 1,
      recovered_expired_count: 0,
      recovered_attempt_ids: ["33333333-3333-4333-8333-333333333333"],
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
          : { allowed: false, remaining: 0, retryAfterSeconds: 30 },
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
      recoverStaleManualFallbacks: recoverImpl
        ? async () => {
            recoverCallCount += 1;
            return recoverImpl();
          }
        : defaultRecover,
    },
  };

  const route = loadTsModule(
    path.join(SRC_ROOT, "app/api/studio/ai-text/manual-fallback/recover/route.ts"),
    overrides,
    new Map()
  );
  return { route, getRecoverCallCount: () => recoverCallCount };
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
    const h = makeHarness();
    assert.equal(typeof h.route.POST, "function");
    assert.equal(h.route.GET, undefined);
    assert.equal(h.route.PUT, undefined);
    assert.equal(h.route.DELETE, undefined);

    assert.equal(
      (await h.route.POST(makeRequest({ cookieToken: "" }))).status,
      401
    );
    assert.equal(
      (
        await h.route.POST(
          makeRequest({
            cookieToken: "",
            authorization: `Bearer ${WORKER_TOKEN}`,
          })
        )
      ).status,
      401
    );
    assert.equal(h.getRecoverCallCount(), 0);
  }
);

await runTest(
  "2. Rate limit (429 + Retry-After) & missing DB env (503)",
  async () => {
    const hRl = makeHarness({ rateLimitAllowed: false });
    const resRl = await hRl.route.POST(makeRequest());
    assert.equal(resRl.status, 429);
    assert.equal(resRl.headers.get("retry-after"), "30");
    assert.equal(hRl.getRecoverCallCount(), 0);

    const hEnv = makeHarness({ hasDbEnv: false });
    const resEnv = await hEnv.route.POST(makeRequest());
    assert.equal(resEnv.status, 503);
    assert.equal(hEnv.getRecoverCallCount(), 0);
  }
);

await runTest(
  "3. Strict Content-Type (415) & Body validation (400): rejects invalid JSON, non-object, and ANY client policy/target parameters",
  async () => {
    const h = makeHarness();

    assert.equal(
      (await h.route.POST(makeRequest({ contentType: "text/plain" }))).status,
      415
    );
    for (const badRaw of ["{bad", "[]", "null", "true", '"ok"']) {
      assert.equal(
        (await h.route.POST(makeRequest({ rawBody: badRaw }))).status,
        400
      );
    }
    for (const badObj of [
      { attempt_id: "33333333-3333-4333-8333-333333333333" },
      { grace_period_seconds: 0 },
      { force: true },
      { job_id: "11111111-1111-4111-8111-111111111111" },
    ]) {
      const res = await h.route.POST(makeRequest({ body: badObj }));
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, "BAD_REQUEST");
    }
    assert.equal(h.getRecoverCallCount(), 0);
  }
);

await runTest(
  "4. Happy path: empty {} body invokes recoverStaleManualFallbacks() and returns 200 OK with no-store",
  async () => {
    const h = makeHarness();
    const res = await h.route.POST(makeRequest({ body: {} }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store, no-cache, must-revalidate");
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.recovered_count, 1);
    assert.equal(json.recovered_draining_count, 1);
    assert.equal(json.recovered_expired_count, 0);
    assert.equal(h.getRecoverCallCount(), 1);
  }
);

await runTest(
  "5. Fail-closed on RPC error, transport_error, invalid_response, and unexpected throw (NEVER false success)",
  async () => {
    const hRpc = makeHarness({
      recoverImpl: async () => ({
        ok: false,
        kind: "rpc_error",
        rpcError: { code: "P0001", message: "INTERNAL_DB_FAILURE" },
      }),
    });
    const rRpc = await hRpc.route.POST(makeRequest({ body: {} }));
    assert.equal(rRpc.status, 500);
    assert.equal((await rRpc.json()).ok, false);

    const hTrans = makeHarness({
      recoverImpl: async () => ({ ok: false, kind: "transport_error" }),
    });
    const rTrans = await hTrans.route.POST(makeRequest({ body: {} }));
    assert.equal(rTrans.status, 500);
    assert.equal((await rTrans.json()).ok, false);

    const hInvalid = makeHarness({
      recoverImpl: async () => ({ ok: false, kind: "invalid_response" }),
    });
    const rInvalid = await hInvalid.route.POST(makeRequest({ body: {} }));
    assert.equal(rInvalid.status, 500);
    assert.equal((await rInvalid.json()).ok, false);

    const hThrow = makeHarness({
      recoverImpl: async () => {
        throw new Error("RAW_SECRET_DB_ERR");
      },
    });
    const rThrow = await hThrow.route.POST(makeRequest({ body: {} }));
    assert.equal(rThrow.status, 500);
    const jThrow = await rThrow.json();
    assert.equal(jThrow.ok, false);
    assert.ok(!JSON.stringify(jThrow).includes("RAW_SECRET_DB_ERR"));
  }
);

await runTest(
  "6. Static boundary check: recover route has ZERO direct DB writes and ZERO provider imports",
  async () => {
    const src = fs.readFileSync(
      path.join(SRC_ROOT, "app/api/studio/ai-text/manual-fallback/recover/route.ts"),
      "utf8"
    );
    assert.ok(!src.includes("createSupabaseAdminClient"));
    assert.ok(!src.includes("@/lib/ai/router"));
    assert.ok(!src.includes("@/lib/ai/providers/"));
    assert.ok(!src.includes("runManualFallbackAttempt"));
    assert.ok(!/\.from\s*\(/.test(src));
    assert.ok(!/\.rpc\s*\(/.test(src));
  }
);

const failed = results.filter((r) => !r.ok);
console.log(
  `\nSummary: ${results.length - failed.length} passed, ${failed.length} failed (total ${results.length})`
);
if (failed.length > 0) process.exit(1);
