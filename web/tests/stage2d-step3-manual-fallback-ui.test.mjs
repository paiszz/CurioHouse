/**
 * Milestone 3.5D Stage 2D — Step 3 (Substep 3.1) Offline Tests
 * Targets:
 * - `web/src/lib/studio-governance-actions.ts` (`triggerManualFallback`, `recoverStaleFallbackAttempts`)
 * - `web/src/components/ManualFallbackModal.tsx`
 *
 * Run from `web/`:
 *   node tests/stage2d-step3-manual-fallback-ui.test.mjs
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
const React = require(path.join(WEB_ROOT, "node_modules", "react"));
const { renderToStaticMarkup } = require(
  path.join(WEB_ROOT, "node_modules", "react-dom", "server")
);

function loadTsxModule(filePath, overrides = {}, cache = new Map()) {
  const abs = path.resolve(filePath);
  if (cache.has(abs)) return cache.get(abs).exports;

  const source = fs.readFileSync(abs, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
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
      const candidates = [
        `${base}.tsx`,
        `${base}.ts`,
        path.join(base, "index.tsx"),
        path.join(base, "index.ts"),
      ];
      const target = candidates.find((p) => fs.existsSync(p));
      if (!target) {
        throw new Error(`Cannot resolve alias module: ${specifier}`);
      }
      return loadTsxModule(target, overrides, cache);
    }
    return require(specifier);
  };

  const fn = new Function("require", "module", "exports", outputText);
  fn(localRequire, mod, mod.exports);
  return mod.exports;
}

const JOB_ID = "30000000-0000-4000-8000-000000000001";
const EPISODE_ID = "20000000-0000-4000-8000-000000000001";
const ATTEMPT_ID = "40000000-0000-4000-8000-000000000001";
const IDEMPOTENCY_KEY = "idem-secret-key-9999-aaaa-bbbb";

const actions = loadTsxModule(
  path.join(SRC_ROOT, "lib", "studio-governance-actions.ts")
);
const { ManualFallbackModal } = loadTsxModule(
  path.join(SRC_ROOT, "components", "ManualFallbackModal.tsx")
);

function makeJobView(overrides = {}) {
  return {
    id: JOB_ID,
    episodeId: EPISODE_ID,
    agentId: "rohan",
    status: "failed",
    attempts: 2,
    maxAttempts: 3,
    fallbackCount: 1,
    isLocked: false,
    lastError: "Antigravity CLI timeout",
    providerUsed: "antigravity_cli",
    createdAt: "2026-12-13T09:50:00.000Z",
    updatedAt: "2026-12-13T09:58:00.000Z",
    latestFallbackAttempt: null,
    fallbackAttempts: [],
    remainingFallbackAttempts: 1,
    canTriggerManualFallback: true,
    fallbackIneligibleReason: null,
    // Extra accidental sensitive keys MUST NEVER render
    prompt: "RAW_SECRET_PROMPT_DO_NOT_RENDER",
    configSnapshotJson: { secret: "RAW_CONFIG_SECRET" },
    ...overrides,
  };
}

const POLICY = {
  perProviderTimeoutSeconds: 15,
  providerCount: 3,
  nominalHttpBudgetSeconds: 45,
  defaultLeaseTtlSeconds: 120,
  gracePeriodSeconds: 30,
  maxAttemptsPerJob: 2,
  updatedAt: "2026-12-13T09:00:00.000Z",
};

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test("1. triggerManualFallback sends strictly 4 allowlisted fields and validates 200 response", async () => {
  let fetchCalls = 0;
  let capturedUrl = null;
  let capturedBody = null;

  const res = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      ceoFallbackApproved: true,
      reason: "Worker lokal gagal, setujui fallback manual.",
    },
    async (url, init) => {
      fetchCalls += 1;
      capturedUrl = url;
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          idempotent_replay: false,
          attempt_id: ATTEMPT_ID,
          job_id: JOB_ID,
          episode_id: EPISODE_ID,
          agent_id: "rohan",
          attempt_number: 2,
          fallback_count: 2,
          fencing_token: 11,
          status: "completed",
          job_status: "completed",
          episode_status: "waiting_script_approval",
          provider_used: "gemini",
        }),
      };
    }
  );

  assert.equal(fetchCalls, 1);
  assert.equal(capturedUrl, "/api/studio/ai-text/manual-fallback");
  assert.deepEqual(Object.keys(capturedBody).sort(), [
    "ceo_fallback_approved",
    "idempotency_key",
    "job_id",
    "reason",
  ]);
  for (const forbidden of [
    "ceo_session_ref",
    "prompt",
    "model",
    "provider",
    "timeout",
    "fencing_token",
  ]) {
    assert.equal(forbidden in capturedBody, false);
  }
  assert.equal(res.ok, true);
  assert.equal(res.attemptId, ATTEMPT_ID);
  assert.equal(res.attemptNumber, 2);
  assert.equal(res.fallbackCount, 2);
  assert.equal(res.providerUsed, "gemini");
  assert.equal(res.idempotentReplay, false);
});

await test("2. triggerManualFallback enforces ceoFallbackApproved=true and reason 1-500 chars without calling fetch", async () => {
  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const rUnapproved = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      ceoFallbackApproved: false,
      reason: "Valid reason",
    },
    mockFetch
  );
  assert.equal(rUnapproved.ok, false);
  assert.equal(rUnapproved.code, "CONFLICT_CEO_APPROVAL_REQUIRED");

  const rEmptyReason = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      ceoFallbackApproved: true,
      reason: "   ",
    },
    mockFetch
  );
  assert.equal(rEmptyReason.ok, false);
  assert.equal(rEmptyReason.status, 400);

  const rLongReason = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      ceoFallbackApproved: true,
      reason: "x".repeat(501),
    },
    mockFetch
  );
  assert.equal(rLongReason.ok, false);
  assert.equal(rLongReason.status, 400);

  const rBadKey = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: "short",
      ceoFallbackApproved: true,
      reason: "Valid reason",
    },
    mockFetch
  );
  assert.equal(rBadKey.ok, false);
  assert.equal(rBadKey.status, 400);

  for (const ctrlKey of [
    "idem-key-\twith-tab",
    "idem-key-\x1bwith-esc",
    "idem-key-\x7fwith-del",
  ]) {
    const rCtrl = await actions.triggerManualFallback(
      {
        jobId: JOB_ID,
        idempotencyKey: ctrlKey,
        ceoFallbackApproved: true,
        reason: "Valid reason",
      },
      mockFetch
    );
    assert.equal(rCtrl.ok, false);
    assert.equal(rCtrl.status, 400);
  }
  assert.equal(fetchCalls, 0);
});

await test("3. triggerManualFallback handles HTTP errors (draining 504, 409, 401), malformed response, and network error with ZERO retry", async () => {
  let calls = 0;
  const r504 = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      ceoFallbackApproved: true,
      reason: "Fallback attempt",
    },
    async () => {
      calls += 1;
      return {
        ok: false,
        status: 504,
        json: async () => ({
          ok: false,
          code: "PROVIDER_TIMEOUT",
          error: "Provider timeout; attempt masuk status draining.",
          attempt_id: ATTEMPT_ID,
          attempt_number: 1,
          fallback_count: 1,
          attempt_status: "draining",
          provider_termination_state: "unconfirmed",
          drain_until: "2026-12-13T10:05:00.000Z",
        }),
      };
    }
  );
  assert.equal(calls, 1);
  assert.equal(r504.ok, false);
  assert.equal(r504.status, 504);
  assert.equal(r504.attemptStatus, "draining");
  assert.equal(r504.providerTerminationState, "unconfirmed");
  assert.equal(r504.drainUntil, "2026-12-13T10:05:00.000Z");

  let malformedCalls = 0;
  const rMalformed = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      ceoFallbackApproved: true,
      reason: "Fallback attempt",
    },
    async () => {
      malformedCalls += 1;
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  );
  assert.equal(malformedCalls, 1);
  assert.equal(rMalformed.ok, false);
  assert.equal(rMalformed.code, "INVALID_SERVER_RESPONSE");

  let mismatchCalls = 0;
  const rJobMismatch = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      ceoFallbackApproved: true,
      reason: "Fallback attempt",
    },
    async () => {
      mismatchCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          idempotent_replay: false,
          attempt_id: ATTEMPT_ID,
          job_id: "99999999-0000-4000-8000-000000000099",
          attempt_number: 1,
          fallback_count: 1,
          status: "completed",
          job_status: "completed",
        }),
      };
    }
  );
  assert.equal(mismatchCalls, 1);
  assert.equal(rJobMismatch.ok, false);
  assert.equal(rJobMismatch.code, "INVALID_SERVER_RESPONSE");

  let netCalls = 0;
  const rNet = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      ceoFallbackApproved: true,
      reason: "Fallback attempt",
    },
    async () => {
      netCalls += 1;
      throw new Error("ETIMEDOUT");
    }
  );
  assert.equal(netCalls, 1);
  assert.equal(rNet.ok, false);
  assert.equal(rNet.networkError, true);
  assert.equal(rNet.code, "NETWORK_ERROR");
});

await test("4. recoverStaleFallbackAttempts sends exact '{}' body, validates 4 fields, and has ZERO automatic retry", async () => {
  let fetchCalls = 0;
  let capturedUrl = null;
  let capturedBody = null;

  const res = await actions.recoverStaleFallbackAttempts(async (url, init) => {
    fetchCalls += 1;
    capturedUrl = url;
    capturedBody = init.body;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        recovered_count: 2,
        recovered_draining_count: 1,
        recovered_expired_count: 1,
        recovered_attempt_ids: [ATTEMPT_ID],
      }),
    };
  });

  assert.equal(fetchCalls, 1);
  assert.equal(capturedUrl, "/api/studio/ai-text/manual-fallback/recover");
  assert.equal(capturedBody, "{}");
  assert.equal(res.ok, true);
  assert.equal(res.recoveredCount, 2);
  assert.equal(res.recoveredDrainingCount, 1);
  assert.equal(res.recoveredExpiredCount, 1);
  assert.deepEqual(res.recoveredAttemptIds, [ATTEMPT_ID]);

  // Malformed response fails closed
  const rBad = await actions.recoverStaleFallbackAttempts(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, recovered_count: 1 }),
  }));
  assert.equal(rBad.ok, false);
  assert.equal(rBad.code, "INVALID_SERVER_RESPONSE");

  // Network error has zero retry
  let netCalls = 0;
  const rNet = await actions.recoverStaleFallbackAttempts(async () => {
    netCalls += 1;
    throw new Error("ECONNREFUSED");
  });
  assert.equal(netCalls, 1);
  assert.equal(rNet.ok, false);
  assert.equal(rNet.code, "NETWORK_ERROR");
});

await test("5. ManualFallbackModal renders job/policy/provider order/quota warning, NEVER leaks idempotencyKey or secrets, and disables submit initially", async () => {
  const html = renderToStaticMarkup(
    React.createElement(ManualFallbackModal, {
      job: makeJobView(),
      policy: POLICY,
      idempotencyKey: IDEMPOTENCY_KEY,
      isSubmitting: false,
      errorMessage: null,
      onConfirm: () => {},
      onClose: () => {},
    })
  );

  assert.match(html, /data-testid="manual-fallback-modal"/);
  assert.ok(html.includes(JOB_ID));
  assert.ok(html.includes(EPISODE_ID));
  assert.match(html, /rohan/);
  assert.match(html, /Attempt ke-2 dari 2/);
  assert.match(html, /Gemini → Groq → OpenRouter/);
  assert.match(html, /15s \(3 provider\)/);
  assert.match(html, /45s/);
  assert.match(html, /120s \/ 30s/);
  assert.match(html, /data-testid="manual-fallback-quota-warning"/);
  // Submit button MUST be disabled when checkbox not checked & reason empty
  assert.match(html, /data-testid="manual-fallback-submit-btn"[^>]*disabled/);
  // Idempotency key & sensitive fields MUST NEVER appear in DOM
  assert.equal(html.includes(IDEMPOTENCY_KEY), false);
  assert.equal(html.includes("RAW_SECRET_PROMPT_DO_NOT_RENDER"), false);
  assert.equal(html.includes("RAW_CONFIG_SECRET"), false);
});

await test("6. ManualFallbackModal disables submit/close/cancel during loading and renders success, error, and draining states", async () => {
  const html = renderToStaticMarkup(
    React.createElement(ManualFallbackModal, {
      job: makeJobView(),
      policy: POLICY,
      idempotencyKey: IDEMPOTENCY_KEY,
      isSubmitting: true,
      errorMessage: "Provider timeout.",
      successMessage: "Fallback selesai via gemini.",
      drainingInfo: {
        attemptStatus: "draining",
        providerTerminationState: "unconfirmed",
        drainUntil: "2026-12-13T10:05:00.000Z",
      },
      onConfirm: () => {},
      onClose: () => {},
    })
  );

  assert.match(html, /data-testid="manual-fallback-loading"/);
  assert.match(html, /data-testid="manual-fallback-submit-btn"[^>]*disabled/);
  assert.match(html, /data-testid="manual-fallback-close-btn"[^>]*disabled/);
  assert.match(html, /data-testid="manual-fallback-cancel-btn"[^>]*disabled/);
  assert.match(html, /data-testid="manual-fallback-success"/);
  assert.match(html, /data-testid="manual-fallback-error"/);
  assert.match(html, /data-testid="manual-fallback-draining-info"/);
  assert.match(html, /2026-12-13 10:05:00 UTC/);
  assert.match(html, /unconfirmed/);
  assert.equal(html.includes(IDEMPOTENCY_KEY), false);
});

await test("7. Static security boundary: modal does not generate idempotency keys, zero direct Supabase, zero retry loops", async () => {
  const modalSrc = fs.readFileSync(
    path.join(SRC_ROOT, "components", "ManualFallbackModal.tsx"),
    "utf8"
  );
  const actionsSrc = fs.readFileSync(
    path.join(SRC_ROOT, "lib", "studio-governance-actions.ts"),
    "utf8"
  );

  assert.doesNotMatch(modalSrc, /randomUUID|uuid|localStorage|sessionStorage/);
  assert.doesNotMatch(modalSrc, /createSupabaseAdminClient|createClient\(/);
  assert.doesNotMatch(actionsSrc, /createSupabaseAdminClient|createClient\(/);
  assert.doesNotMatch(actionsSrc, /SUPABASE_SECRET_KEY|WORKER_API_TOKEN/);
});

console.log(`\nALL ${passed}/7 STAGE 2D SUBSTEP 3.1 TESTS PASSED`);
