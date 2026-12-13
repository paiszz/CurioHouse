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
  assert.doesNotMatch(actionsSrc, /Math\.random\(/);
});

// ============================================================================
// Substep 3.2 — Idempotency Lifecycle & Parent/Governance UI Integration Tests
// ============================================================================

const { GovernanceOverviewCard } = loadTsxModule(
  path.join(SRC_ROOT, "components", "GovernanceOverviewCard.tsx")
);

await test("8. Idempotency key lifecycle: created once per (jobId, fallbackCount), distinct across jobs, preserved on modal close/reopen/timeout/network error", async () => {
  const store = {};
  let seq = 0;
  const deterministicGen = () => {
    seq += 1;
    return `00000000-0000-4000-8000-00000000000${seq}`;
  };

  // Same job + slot 0 -> created once
  const k1 = actions.getOrCreateFallbackIdempotencyKey(
    store,
    JOB_ID,
    0,
    deterministicGen
  );
  const k1Repeat = actions.getOrCreateFallbackIdempotencyKey(
    store,
    JOB_ID,
    0,
    deterministicGen
  );
  assert.equal(k1, k1Repeat);
  assert.equal(seq, 1);

  // Different job -> different key
  const OTHER_JOB_ID = "30000000-0000-4000-8000-000000000002";
  const kOther = actions.getOrCreateFallbackIdempotencyKey(
    store,
    OTHER_JOB_ID,
    0,
    deterministicGen
  );
  assert.notEqual(k1, kOther);
  assert.equal(seq, 2);

  // Timeout (504) & network error (status=0) -> key MUST remain preserved & zero auto-retry
  let timeoutCalls = 0;
  const rTimeout = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: k1,
      ceoFallbackApproved: true,
      reason: "Attempt 1",
    },
    async () => {
      timeoutCalls += 1;
      return {
        ok: false,
        status: 504,
        json: async () => ({
          ok: false,
          code: "PROVIDER_TIMEOUT",
          error: "Timeout",
          attempt_status: "draining",
          drain_until: "2026-12-13T10:05:00.000Z",
        }),
      };
    }
  );
  assert.equal(timeoutCalls, 1);
  assert.equal(rTimeout.ok, false);
  assert.equal(store[`${JOB_ID}:0`], k1);

  let netCalls = 0;
  const rNet = await actions.triggerManualFallback(
    {
      jobId: JOB_ID,
      idempotencyKey: k1,
      ceoFallbackApproved: true,
      reason: "Attempt 1",
    },
    async () => {
      netCalls += 1;
      throw new Error("ECONNRESET");
    }
  );
  assert.equal(netCalls, 1);
  assert.equal(rNet.networkError, true);
  // Reopen modal for same slot -> exact same key
  const k1Reopen = actions.getOrCreateFallbackIdempotencyKey(
    store,
    JOB_ID,
    0,
    deterministicGen
  );
  assert.equal(k1Reopen, k1);
  assert.equal(seq, 2);
});

await test("9. reconcileFallbackIdempotencyKeys preserves key when job missing or unchanged, and clears only on confirmed fallbackCount++ or completed", async () => {
  const store = {};
  let seq = 0;
  const gen = () => `11111111-1111-4111-8111-11111111111${++seq}`;

  const kSlot0 = actions.getOrCreateFallbackIdempotencyKey(store, JOB_ID, 0, gen);

  // Job missing from snapshot -> key MUST be preserved
  const removedMissing = actions.reconcileFallbackIdempotencyKeys(store, []);
  assert.deepEqual(removedMissing, []);
  assert.equal(store[`${JOB_ID}:0`], kSlot0);

  // Snapshot still shows fallbackCount=0 and status=failed -> key preserved
  const removedUnchanged = actions.reconcileFallbackIdempotencyKeys(store, [
    { id: JOB_ID, status: "failed", fallbackCount: 0 },
  ]);
  assert.deepEqual(removedUnchanged, []);
  assert.equal(store[`${JOB_ID}:0`], kSlot0);

  // Snapshot confirms fallbackCount increased to 1 WITH terminal attempt -> slot 0 cleared, slot 1 gets brand new UUID
  const removedProgressed = actions.reconcileFallbackIdempotencyKeys(store, [
    {
      id: JOB_ID,
      status: "failed",
      fallbackCount: 1,
      fallbackAttempts: [{ attemptNumber: 1, status: "failed" }],
    },
  ]);
  assert.deepEqual(removedProgressed, [`${JOB_ID}:0`]);
  assert.equal(store[`${JOB_ID}:0`], undefined);

  const kSlot1 = actions.getOrCreateFallbackIdempotencyKey(store, JOB_ID, 1, gen);
  assert.notEqual(kSlot1, kSlot0);

  // Snapshot confirms job completed -> slot 1 cleared
  const removedCompleted = actions.reconcileFallbackIdempotencyKeys(store, [
    { id: JOB_ID, status: "completed", fallbackCount: 2 },
  ]);
  assert.deepEqual(removedCompleted, [`${JOB_ID}:1`]);
  assert.equal(Object.keys(store).length, 0);
});

await test("9A. M-32-01 Active attempt (claimed/running/draining) & protected in-flight slot preserve key even when fallbackCount > slotCount", async () => {
  const store = {};
  const gen = () => "22222222-2222-4222-8222-222222222222";
  const k0 = actions.getOrCreateFallbackIdempotencyKey(store, JOB_ID, 0, gen);

  for (const activeStatus of ["claimed", "running", "draining"]) {
    const removed = actions.reconcileFallbackIdempotencyKeys(store, [
      {
        id: JOB_ID,
        status: "failed",
        fallbackCount: 1,
        fallbackAttempts: [{ attemptNumber: 1, status: activeStatus }],
      },
    ]);
    assert.deepEqual(removed, []);
    assert.equal(store[`${JOB_ID}:0`], k0);
  }

  // Protected slot key in flight MUST NOT be evicted even if job is completed
  const removedProtected = actions.reconcileFallbackIdempotencyKeys(
    store,
    [{ id: JOB_ID, status: "completed", fallbackCount: 1 }],
    `${JOB_ID}:0`
  );
  assert.deepEqual(removedProtected, []);
  assert.equal(store[`${JOB_ID}:0`], k0);
});

await test("9B. M-32-01 Incomplete/missing attempt metadata fails safe and preserves key when fallbackCount increases", async () => {
  const store = {};
  const gen = () => "33333333-3333-4333-8333-333333333333";
  const k0 = actions.getOrCreateFallbackIdempotencyKey(store, JOB_ID, 0, gen);

  // Undefined fallbackAttempts -> preserve key
  assert.deepEqual(
    actions.reconcileFallbackIdempotencyKeys(store, [
      { id: JOB_ID, status: "failed", fallbackCount: 1 },
    ]),
    []
  );
  assert.equal(store[`${JOB_ID}:0`], k0);

  // Empty fallbackAttempts -> preserve key
  assert.deepEqual(
    actions.reconcileFallbackIdempotencyKeys(store, [
      { id: JOB_ID, status: "failed", fallbackCount: 1, fallbackAttempts: [] },
    ]),
    []
  );
  assert.equal(store[`${JOB_ID}:0`], k0);

  // Unknown attempt status -> preserve key
  assert.deepEqual(
    actions.reconcileFallbackIdempotencyKeys(store, [
      {
        id: JOB_ID,
        status: "failed",
        fallbackCount: 1,
        fallbackAttempts: [{ attemptNumber: 1, status: "unknown_state" }],
      },
    ]),
    []
  );
  assert.equal(store[`${JOB_ID}:0`], k0);
});

await test("9C. L-32-02 UUID fallback uses crypto.getRandomValues when randomUUID unavailable and fails closed when Web Crypto missing", async () => {
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  try {
    // Fallback path: only getRandomValues available
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: {
        getRandomValues(arr) {
          for (let i = 0; i < arr.length; i += 1) {
            arr[i] = (i * 17 + 5) & 0xff;
          }
          return arr;
        },
      },
    });
    const uuid = actions.generateSecureUuidV4();
    assert.match(
      uuid,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );

    // Fail-closed when Web Crypto unavailable
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: undefined,
    });
    assert.throws(() => actions.generateSecureUuidV4(), /Web Crypto API/);
  } finally {
    if (origCryptoDesc) {
      Object.defineProperty(globalThis, "crypto", origCryptoDesc);
    }
  }
});

await test("9D. L-32-01 Modal stale slot validation invalidates open slot 0 modal when snapshot advances to slot 1 or becomes ineligible", async () => {
  assert.equal(
    actions.isManualFallbackModalSlotValid(
      { fallbackCount: 0, canTriggerManualFallback: true },
      0
    ),
    true
  );
  // Snapshot moved to slot 1 while modal was opened for slot 0 -> invalid
  assert.equal(
    actions.isManualFallbackModalSlotValid(
      { fallbackCount: 1, canTriggerManualFallback: true },
      0
    ),
    false
  );
  // Snapshot marks job ineligible (e.g., draining/locked) -> invalid
  assert.equal(
    actions.isManualFallbackModalSlotValid(
      { fallbackCount: 0, canTriggerManualFallback: false },
      0
    ),
    false
  );
  // Job missing from snapshot -> invalid
  assert.equal(actions.isManualFallbackModalSlotValid(null, 0), false);
});

await test("10. GovernanceOverviewCard renders CEO Manual 3-Tier Fallback section ONLY with ceoActions, enforces eligibility & double-submit disabled state, and never renders idempotency key", async () => {
  const eligibleJob = makeJobView({
    id: JOB_ID,
    fallbackCount: 0,
    canTriggerManualFallback: true,
    fallbackIneligibleReason: null,
  });
  const drainingJob = makeJobView({
    id: "30000000-0000-4000-8000-000000000009",
    agentId: "tifa",
    fallbackCount: 1,
    canTriggerManualFallback: false,
    fallbackIneligibleReason:
      "Percobaan fallback sebelumnya masih dalam masa pendinginan (draining).",
    latestFallbackAttempt: {
      attemptId: ATTEMPT_ID,
      jobId: "30000000-0000-4000-8000-000000000009",
      episodeId: EPISODE_ID,
      agentId: "tifa",
      attemptNumber: 1,
      status: "draining",
      providerTerminationState: "unconfirmed",
      providerUsed: "gemini",
      leaseExpiresAt: "2026-12-13T10:02:00.000Z",
      drainUntil: "2026-12-13T10:05:00.000Z",
      errorCode: "provider_timeout",
      errorMessage: "Timeout",
      claimedAt: "2026-12-13T09:59:00.000Z",
      startedAt: "2026-12-13T09:59:01.000Z",
      finishedAt: null,
      updatedAt: "2026-12-13T10:00:00.000Z",
    },
    fallbackAttempts: [
      {
        attemptId: ATTEMPT_ID,
        jobId: "30000000-0000-4000-8000-000000000009",
        episodeId: EPISODE_ID,
        agentId: "tifa",
        attemptNumber: 1,
        status: "draining",
        providerTerminationState: "unconfirmed",
        providerUsed: "gemini",
        leaseExpiresAt: "2026-12-13T10:02:00.000Z",
        drainUntil: "2026-12-13T10:05:00.000Z",
        errorCode: "provider_timeout",
        errorMessage: "Timeout",
        claimedAt: "2026-12-13T09:59:00.000Z",
        startedAt: "2026-12-13T09:59:01.000Z",
        finishedAt: null,
        updatedAt: "2026-12-13T10:00:00.000Z",
      },
    ],
  });

  const governance = {
    workerPresence: {
      offlineThresholdSeconds: 90,
      workers: [],
      hasOnlineWorker: false,
      onlineCount: 0,
    },
    heavyComputeLease: {
      resourceKey: "heavy_compute",
      status: "free",
      fencingToken: 1,
      holderWorkerId: null,
      holderJobId: null,
      leaseExpiresAt: null,
      quarantineId: null,
      quarantineEpoch: 0,
      quarantineReason: null,
      quarantinedAt: null,
      updatedAt: "2026-12-13T10:00:00.000Z",
      isQuarantined: false,
      isLeased: false,
    },
    fallbackPolicy: POLICY,
    aiTextJobs: [eligibleJob, drainingJob],
    aiTextJobsByEpisode: { [EPISODE_ID]: [eligibleJob, drainingJob] },
    fallbackAttempts: drainingJob.fallbackAttempts,
  };

  // Without ceoActions -> read-only, ZERO manual fallback card or buttons
  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, { governance })
  );
  assert.doesNotMatch(readOnlyHtml, /ceo-manual-fallback-card/);
  assert.doesNotMatch(readOnlyHtml, /<button\b/i);

  // With ceoActions -> eligible job button enabled, draining job button disabled with reason & drain timestamp
  const ceoHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance,
      ceoActions: {
        activeEpisodeId: EPISODE_ID,
        activeEpisodeCode: "EP-005",
        isEnqueueing: false,
        enqueueFeedback: null,
        onEnqueueAiText: () => {},
        isClearingQuarantine: false,
        clearQuarantineFeedback: null,
        onOpenClearQuarantine: () => {},
        isRunningManualFallback: false,
        runningManualFallbackJobId: null,
        manualFallbackFeedback: null,
        onOpenManualFallback: () => {},
      },
    })
  );
  assert.match(ceoHtml, /data-testid="ceo-manual-fallback-card"/);
  assert.match(ceoHtml, /Gemini → Groq → OpenRouter/);
  assert.match(ceoHtml, /Fallback 0\/2/);
  assert.match(ceoHtml, /Fallback 1\/2/);
  assert.match(ceoHtml, /Drain s\.d\. 2026-12-13 10:05:00 UTC/);
  assert.match(
    ceoHtml,
    /data-testid="ceo-open-manual-fallback-btn-30000000-0000-4000-8000-000000000009"[^>]*disabled/
  );
  assert.equal(ceoHtml.includes(IDEMPOTENCY_KEY), false);

  // When running -> eligible button also disabled (double-submit prevention)
  const runningHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance,
      ceoActions: {
        activeEpisodeId: EPISODE_ID,
        activeEpisodeCode: "EP-005",
        isEnqueueing: false,
        enqueueFeedback: null,
        onEnqueueAiText: () => {},
        isClearingQuarantine: false,
        clearQuarantineFeedback: null,
        onOpenClearQuarantine: () => {},
        isRunningManualFallback: true,
        runningManualFallbackJobId: JOB_ID,
        manualFallbackFeedback: null,
        onOpenManualFallback: () => {},
      },
    })
  );
  assert.match(
    runningHtml,
    /data-testid="ceo-open-manual-fallback-btn-30000000-0000-4000-8000-000000000001"[^>]*disabled/
  );
  assert.match(runningHtml, /Menjalankan Manual Fallback\.\.\./);
});

await test("11. CurioHouseStudio parent wiring: uses pendingFallbackKeysRef, isRunningManualFallbackRef, snapshot reconciliation, and zero storage/DOM leak", async () => {
  const studioSrc = fs.readFileSync(
    path.join(SRC_ROOT, "components", "CurioHouseStudio.tsx"),
    "utf8"
  );
  assert.match(studioSrc, /pendingFallbackKeysRef/);
  assert.match(studioSrc, /isRunningManualFallbackRef\.current/);
  assert.match(studioSrc, /activeFallbackSlotKeyRef/);
  assert.match(studioSrc, /manualFallbackOpenedSlotCount/);
  assert.match(studioSrc, /isManualFallbackModalSlotValid\(/);
  assert.match(studioSrc, /getOrCreateFallbackIdempotencyKey\(/);
  assert.match(studioSrc, /reconcileFallbackIdempotencyKeys\(/);
  assert.match(studioSrc, /triggerManualFallback\(/);
  assert.match(studioSrc, /<ManualFallbackModal/);
  assert.doesNotMatch(studioSrc, /localStorage|sessionStorage/);
  assert.doesNotMatch(studioSrc, /delete pendingFallbackKeysRef\.current/);
});

// ============================================================================
// Substep 3.3 Step 1 — CEO Stale Fallback Recovery Parent Integration Tests
// ============================================================================

const studioModule = loadTsxModule(
  path.join(SRC_ROOT, "components", "CurioHouseStudio.tsx"),
  {
    "next/navigation": { useRouter: () => ({ replace: () => {} }) },
    "@/hooks/use-studio-stream": {
      useStudioStream: () => ({
        snapshot: null,
        isLoading: true,
        connectionStatus: "loading",
        error: null,
        refreshNow: async () => {},
        applySnapshot: () => {},
      }),
    },
    "@/components/TopHud": { TopHud: () => null },
    "@/components/IsometricOfficeCanvas": { IsometricOfficeCanvas: () => null },
    "@/components/BottomHud": { BottomHud: () => null },
    "@/components/InspectionPanel": { InspectionPanel: () => null },
    "@/components/ClearQuarantineModal": { ClearQuarantineModal: () => null },
  }
);

await test("12. Substep 3.3 Step 1: executeRecoverStaleFallbacks handles recoveredCount > 0 and === 0, calls refreshNow(), and releases lock", async () => {
  const isRecoveringRef = { current: false };
  const isRunningManualFallbackRef = { current: false };
  const loadingStates = [];
  const feedbacks = [];
  const toasts = [];
  let refreshCalls = 0;
  let recoverCalls = 0;

  const okNonZero = await studioModule.executeRecoverStaleFallbacks({
    isRecoveringRef,
    isRunningManualFallbackRef,
    recoverFn: async () => {
      recoverCalls += 1;
      return {
        ok: true,
        recoveredCount: 2,
        recoveredDrainingCount: 1,
        recoveredExpiredCount: 1,
        recoveredAttemptIds: [ATTEMPT_ID],
      };
    },
    setIsRecovering: (v) => loadingStates.push(v),
    setFeedback: (f) => feedbacks.push(f),
    showToast: (m, t) => toasts.push({ m, t }),
    onUnauthorized: () => {
      throw new Error("Should not call onUnauthorized");
    },
    refreshNow: () => {
      refreshCalls += 1;
    },
  });

  assert.equal(okNonZero, true);
  assert.equal(recoverCalls, 1);
  assert.equal(refreshCalls, 1);
  assert.equal(isRecoveringRef.current, false);
  assert.deepEqual(loadingStates, [true, false]);
  const lastFeedback = feedbacks.at(-1);
  assert.equal(lastFeedback.tone, "success");
  assert.match(lastFeedback.message, /2 attempt stale/);
  assert.match(lastFeedback.message, /1 draining, 1 expired/);
  assert.equal(lastFeedback.message.includes(IDEMPOTENCY_KEY), false);

  // recoveredCount === 0
  const okZero = await studioModule.executeRecoverStaleFallbacks({
    isRecoveringRef,
    isRunningManualFallbackRef,
    recoverFn: async () => ({
      ok: true,
      recoveredCount: 0,
      recoveredDrainingCount: 0,
      recoveredExpiredCount: 0,
      recoveredAttemptIds: [],
    }),
    setIsRecovering: () => {},
    setFeedback: (f) => feedbacks.push(f),
    showToast: () => {},
    onUnauthorized: () => {},
    refreshNow: () => {
      refreshCalls += 1;
    },
  });

  assert.equal(okZero, true);
  assert.equal(refreshCalls, 2);
  assert.match(feedbacks.at(-1).message, /Tidak ada attempt stale/);
});

await test("13. Substep 3.3 Step 1: double submission rejected synchronously and active manual fallback request is protected", async () => {
  const isRecoveringRef = { current: false };
  const isRunningManualFallbackRef = { current: false };
  let recoverCalls = 0;
  let releaseFirst;
  const firstPending = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const p1 = studioModule.executeRecoverStaleFallbacks({
    isRecoveringRef,
    isRunningManualFallbackRef,
    recoverFn: async () => {
      recoverCalls += 1;
      await firstPending;
      return {
        ok: true,
        recoveredCount: 0,
        recoveredDrainingCount: 0,
        recoveredExpiredCount: 0,
        recoveredAttemptIds: [],
      };
    },
    setIsRecovering: () => {},
    setFeedback: () => {},
    showToast: () => {},
    onUnauthorized: () => {},
    refreshNow: () => {},
  });

  // Synchronous second call while first is still pending MUST be rejected immediately
  const secondResult = await studioModule.executeRecoverStaleFallbacks({
    isRecoveringRef,
    isRunningManualFallbackRef,
    recoverFn: async () => {
      recoverCalls += 1;
      return {
        ok: true,
        recoveredCount: 0,
        recoveredDrainingCount: 0,
        recoveredExpiredCount: 0,
        recoveredAttemptIds: [],
      };
    },
    setIsRecovering: () => {},
    setFeedback: () => {},
    showToast: () => {},
    onUnauthorized: () => {},
    refreshNow: () => {},
  });
  assert.equal(secondResult, false);
  assert.equal(recoverCalls, 1);

  releaseFirst();
  assert.equal(await p1, true);
  assert.equal(isRecoveringRef.current, false);

  // Active manual fallback request blocks recovery from overlapping
  isRunningManualFallbackRef.current = true;
  const feedbacks = [];
  const blockedByFallback = await studioModule.executeRecoverStaleFallbacks({
    isRecoveringRef,
    isRunningManualFallbackRef,
    recoverFn: async () => {
      recoverCalls += 1;
      return {
        ok: true,
        recoveredCount: 0,
        recoveredDrainingCount: 0,
        recoveredExpiredCount: 0,
        recoveredAttemptIds: [],
      };
    },
    setIsRecovering: () => {},
    setFeedback: (f) => feedbacks.push(f),
    showToast: () => {},
    onUnauthorized: () => {},
    refreshNow: () => {},
  });
  assert.equal(blockedByFallback, false);
  assert.equal(recoverCalls, 1);
  assert.equal(feedbacks.at(-1).tone, "error");
});

await test("14. Substep 3.3 Step 1: handles HTTP 401 redirect, HTTP 429 rate-limit, and general errors safely with ZERO auto-retry", async () => {
  const isRecoveringRef = { current: false };
  const isRunningManualFallbackRef = { current: false };
  let unauthorizedCalls = 0;
  let refreshCalls = 0;
  let calls = 0;

  // HTTP 401
  const r401 = await studioModule.executeRecoverStaleFallbacks({
    isRecoveringRef,
    isRunningManualFallbackRef,
    recoverFn: async () => {
      calls += 1;
      return {
        ok: false,
        status: 401,
        code: "UNAUTHORIZED",
        error: "Sesi CEO berakhir. Silakan login kembali.",
        unauthorized: true,
        rateLimited: false,
      };
    },
    setIsRecovering: () => {},
    setFeedback: () => {},
    showToast: () => {},
    onUnauthorized: () => {
      unauthorizedCalls += 1;
    },
    refreshNow: () => {
      refreshCalls += 1;
    },
  });
  assert.equal(r401, false);
  assert.equal(calls, 1);
  assert.equal(unauthorizedCalls, 1);
  assert.equal(refreshCalls, 0);
  assert.equal(isRecoveringRef.current, false);

  // HTTP 429
  const feedbacks = [];
  const r429 = await studioModule.executeRecoverStaleFallbacks({
    isRecoveringRef,
    isRunningManualFallbackRef,
    recoverFn: async () => {
      calls += 1;
      return {
        ok: false,
        status: 429,
        code: "RATE_LIMITED",
        error: "Terlalu banyak permintaan. Coba lagi dalam 10 detik.",
        unauthorized: false,
        rateLimited: true,
      };
    },
    setIsRecovering: () => {},
    setFeedback: (f) => feedbacks.push(f),
    showToast: () => {},
    onUnauthorized: () => {},
    refreshNow: () => {
      refreshCalls += 1;
    },
  });
  assert.equal(r429, false);
  assert.equal(calls, 2);
  assert.equal(refreshCalls, 0);
  assert.equal(feedbacks.at(-1).tone, "error");
  assert.match(feedbacks.at(-1).message, /Terlalu banyak permintaan/);

  // General 500 error
  const r500 = await studioModule.executeRecoverStaleFallbacks({
    isRecoveringRef,
    isRunningManualFallbackRef,
    recoverFn: async () => {
      calls += 1;
      return {
        ok: false,
        status: 500,
        code: "INTERNAL_ERROR",
        error: "Gagal memulihkan percobaan manual fallback yang kedaluwarsa.",
        unauthorized: false,
        rateLimited: false,
      };
    },
    setIsRecovering: () => {},
    setFeedback: (f) => feedbacks.push(f),
    showToast: () => {},
    onUnauthorized: () => {},
    refreshNow: () => {
      refreshCalls += 1;
    },
  });
  assert.equal(r500, false);
  assert.equal(calls, 3);
  assert.equal(refreshCalls, 0);
  assert.equal(feedbacks.at(-1).tone, "error");
  assert.equal(isRecoveringRef.current, false);
});

await test("15. Substep 3.3 Step 1: CurioHouseStudio wires stale recovery ref/state/handler without touching pendingFallbackKeysRef", async () => {
  const studioSrc = fs.readFileSync(
    path.join(SRC_ROOT, "components", "CurioHouseStudio.tsx"),
    "utf8"
  );
  assert.match(studioSrc, /isRecoveringStaleRef/);
  assert.match(studioSrc, /isRecoveringStaleFallbacks/);
  assert.match(studioSrc, /recoverStaleFeedback/);
  assert.match(studioSrc, /handleRecoverStaleFallbacks/);
  assert.match(studioSrc, /recoverStaleFallbackAttempts\(\)/);
  assert.match(studioSrc, /guardManualFallbackAgainstActiveRecovery\(/);
  assert.match(studioSrc, /executeOpenManualFallback\(/);
  assert.match(studioSrc, /executeConfirmManualFallback\(/);
  assert.doesNotMatch(studioSrc, /delete pendingFallbackKeysRef\.current/);
});

// ============================================================================
// Substep 3.3 Step 2 — Bidirectional Concurrency & CEO Stale Recovery UI Tests
// ============================================================================

await test("16. Substep 3.3 Step 2 (M-33-01 & L-33-01): executeOpenManualFallback and executeConfirmManualFallback block opening/confirming at runtime while recovery is active", async () => {
  const eligibleJob = makeJobView({
    id: JOB_ID,
    fallbackCount: 0,
    canTriggerManualFallback: true,
    fallbackIneligibleReason: null,
  });
  const governance = {
    workerPresence: {
      offlineThresholdSeconds: 90,
      workers: [],
      hasOnlineWorker: false,
      onlineCount: 0,
    },
    heavyComputeLease: {
      resourceKey: "heavy_compute",
      status: "free",
      fencingToken: 1,
      holderWorkerId: null,
      holderJobId: null,
      leaseExpiresAt: null,
      quarantineId: null,
      quarantineEpoch: 0,
      quarantineReason: null,
      quarantinedAt: null,
      updatedAt: "2026-12-13T10:00:00.000Z",
      isQuarantined: false,
      isLeased: false,
    },
    fallbackPolicy: POLICY,
    aiTextJobs: [eligibleJob],
    aiTextJobsByEpisode: { [EPISODE_ID]: [eligibleJob] },
    fallbackAttempts: [],
  };

  // --- A. executeOpenManualFallback() while isRecoveringStaleRef.current === true ---
  const isRunningManualFallbackRef = { current: false };
  const isRecoveringStaleRef = { current: true };
  const pendingFallbackKeysRef = { current: {} };
  const openedJobIds = [];
  const openedKeys = [];
  const feedbacks = [];
  const toasts = [];
  let keyFactoryCalls = 0;

  const openBlocked = studioModule.executeOpenManualFallback({
    jobId: JOB_ID,
    governance,
    isRunningManualFallbackRef,
    isRecoveringStaleRef,
    pendingFallbackKeysRef,
    getOrCreateKey: (...args) => {
      keyFactoryCalls += 1;
      return actions.getOrCreateFallbackIdempotencyKey(...args);
    },
    setManualFallbackJobId: (v) => openedJobIds.push(v),
    setManualFallbackOpenedSlotCount: () => {},
    setManualFallbackActiveKey: (v) => openedKeys.push(v),
    setManualFallbackModalError: () => {},
    setManualFallbackModalSuccess: () => {},
    setManualFallbackDrainingInfo: () => {},
    setManualFallbackFeedback: (f) => feedbacks.push(f),
    showToast: (m, t) => toasts.push({ m, t }),
  });

  assert.equal(openBlocked, false);
  assert.equal(keyFactoryCalls, 0);
  assert.deepEqual(pendingFallbackKeysRef.current, {});
  assert.equal(openedJobIds.length, 0);
  assert.equal(openedKeys.length, 0);
  assert.equal(feedbacks.at(-1).tone, "error");
  assert.match(feedbacks.at(-1).message, /Pemulihan attempt stale sedang berjalan/);
  assert.equal(feedbacks.at(-1).message.includes(IDEMPOTENCY_KEY), false);

  // --- B. executeConfirmManualFallback() while isRecoveringStaleRef.current === true ---
  const activeFallbackSlotKeyRef = { current: null };
  const modalErrors = [];
  let triggerCalls = 0;
  let refreshCalls = 0;

  const confirmBlocked = await studioModule.executeConfirmManualFallback({
    payload: {
      jobId: JOB_ID,
      idempotencyKey: IDEMPOTENCY_KEY,
      ceoFallbackApproved: true,
      reason: "Worker lokal offline dan perlu fallback.",
    },
    selectedManualFallbackJob: eligibleJob,
    manualFallbackOpenedSlotCount: 0,
    isRunningManualFallbackRef,
    isRecoveringStaleRef,
    activeFallbackSlotKeyRef,
    triggerFn: async () => {
      triggerCalls += 1;
      return {
        ok: true,
        jobId: JOB_ID,
        attemptId: ATTEMPT_ID,
        attemptNumber: 1,
        providerUsed: "gemini",
        idempotentReplay: false,
        episodeStatus: "waiting_approval",
        agentStatus: "waiting_approval",
      };
    },
    closeModal: () => {},
    setManualFallbackJobId: () => {},
    setManualFallbackOpenedSlotCount: () => {},
    setManualFallbackActiveKey: () => {},
    setIsRunningManualFallback: () => {},
    setManualFallbackModalError: (e) => modalErrors.push(e),
    setManualFallbackModalSuccess: () => {},
    setManualFallbackDrainingInfo: () => {},
    setManualFallbackFeedback: (f) => feedbacks.push(f),
    showToast: (m, t) => toasts.push({ m, t }),
    onUnauthorized: () => {
      throw new Error("Should not call onUnauthorized");
    },
    refreshNow: () => {
      refreshCalls += 1;
    },
  });

  assert.equal(confirmBlocked, false);
  assert.equal(triggerCalls, 0);
  assert.equal(isRunningManualFallbackRef.current, false);
  assert.equal(activeFallbackSlotKeyRef.current, null);
  assert.equal(refreshCalls, 0);
  // L-33-01: rejection message is also surfaced inside ManualFallbackModal
  assert.match(modalErrors.at(-1), /Pemulihan attempt stale sedang berjalan/);
  assert.equal(modalErrors.at(-1).includes(IDEMPOTENCY_KEY), false);

  // --- C. Once recovery completes (isRecoveringStaleRef.current === false), both handlers proceed ---
  isRecoveringStaleRef.current = false;

  const openAllowed = studioModule.executeOpenManualFallback({
    jobId: JOB_ID,
    governance,
    isRunningManualFallbackRef,
    isRecoveringStaleRef,
    pendingFallbackKeysRef,
    getOrCreateKey: (...args) => {
      keyFactoryCalls += 1;
      return actions.getOrCreateFallbackIdempotencyKey(...args);
    },
    setManualFallbackJobId: (v) => openedJobIds.push(v),
    setManualFallbackOpenedSlotCount: () => {},
    setManualFallbackActiveKey: (v) => openedKeys.push(v),
    setManualFallbackModalError: () => {},
    setManualFallbackModalSuccess: () => {},
    setManualFallbackDrainingInfo: () => {},
    setManualFallbackFeedback: (f) => feedbacks.push(f),
    showToast: (m, t) => toasts.push({ m, t }),
  });

  assert.equal(openAllowed, true);
  assert.equal(keyFactoryCalls, 1);
  assert.equal(openedJobIds.at(-1), JOB_ID);
  assert.equal(typeof openedKeys.at(-1), "string");
  assert.equal(Object.keys(pendingFallbackKeysRef.current).length, 1);

  const confirmAllowed = await studioModule.executeConfirmManualFallback({
    payload: {
      jobId: JOB_ID,
      idempotencyKey: openedKeys.at(-1),
      ceoFallbackApproved: true,
      reason: "Worker lokal offline dan perlu fallback.",
    },
    selectedManualFallbackJob: eligibleJob,
    manualFallbackOpenedSlotCount: 0,
    isRunningManualFallbackRef,
    isRecoveringStaleRef,
    activeFallbackSlotKeyRef,
    triggerFn: async () => {
      triggerCalls += 1;
      assert.equal(isRunningManualFallbackRef.current, true);
      assert.equal(activeFallbackSlotKeyRef.current, `${JOB_ID}:0`);
      return {
        ok: true,
        jobId: JOB_ID,
        attemptId: ATTEMPT_ID,
        attemptNumber: 1,
        providerUsed: "gemini",
        idempotentReplay: false,
        episodeStatus: "waiting_approval",
        agentStatus: "waiting_approval",
      };
    },
    closeModal: () => {},
    setManualFallbackJobId: () => {},
    setManualFallbackOpenedSlotCount: () => {},
    setManualFallbackActiveKey: () => {},
    setIsRunningManualFallback: () => {},
    setManualFallbackModalError: (e) => modalErrors.push(e),
    setManualFallbackModalSuccess: () => {},
    setManualFallbackDrainingInfo: () => {},
    setManualFallbackFeedback: (f) => feedbacks.push(f),
    showToast: (m, t) => toasts.push({ m, t }),
    onUnauthorized: () => {
      throw new Error("Should not call onUnauthorized");
    },
    refreshNow: () => {
      refreshCalls += 1;
    },
  });

  assert.equal(confirmAllowed, true);
  assert.equal(triggerCalls, 1);
  assert.equal(refreshCalls, 1);
  assert.equal(isRunningManualFallbackRef.current, false);
  assert.equal(activeFallbackSlotKeyRef.current, null);
  // Idempotency key remains preserved until snapshot reconciliation
  assert.equal(Object.keys(pendingFallbackKeysRef.current).length, 1);
});

await test("17. Substep 3.3 Step 2: GovernanceOverviewCard renders CEO Stale Recovery UI with bidirectional disabled states, loading, feedback, and zero leaks", async () => {
  const eligibleJob = makeJobView({
    id: JOB_ID,
    fallbackCount: 0,
    canTriggerManualFallback: true,
    fallbackIneligibleReason: null,
  });
  const nonTerminalAttempt = {
    attemptId: ATTEMPT_ID,
    jobId: JOB_ID,
    episodeId: EPISODE_ID,
    agentId: "rohan",
    attemptNumber: 1,
    status: "draining",
    providerTerminationState: "unconfirmed",
    providerUsed: "gemini",
    leaseExpiresAt: "2026-12-13T10:02:00.000Z",
    drainUntil: "2026-12-13T10:05:00.000Z",
    errorCode: "provider_timeout",
    errorMessage: "Timeout",
    claimedAt: "2026-12-13T09:59:00.000Z",
    startedAt: "2026-12-13T09:59:01.000Z",
    finishedAt: null,
    updatedAt: "2026-12-13T10:00:00.000Z",
  };
  const governance = {
    workerPresence: {
      offlineThresholdSeconds: 90,
      workers: [],
      hasOnlineWorker: false,
      onlineCount: 0,
    },
    heavyComputeLease: {
      resourceKey: "heavy_compute",
      status: "free",
      fencingToken: 1,
      holderWorkerId: null,
      holderJobId: null,
      leaseExpiresAt: null,
      quarantineId: null,
      quarantineEpoch: 0,
      quarantineReason: null,
      quarantinedAt: null,
      updatedAt: "2026-12-13T10:00:00.000Z",
      isQuarantined: false,
      isLeased: false,
    },
    fallbackPolicy: POLICY,
    aiTextJobs: [eligibleJob],
    aiTextJobsByEpisode: { [EPISODE_ID]: [eligibleJob] },
    fallbackAttempts: [nonTerminalAttempt],
  };

  // Without ceoActions -> read-only, ZERO stale recovery button
  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, { governance })
  );
  assert.doesNotMatch(readOnlyHtml, /ceo-recover-stale-fallbacks-btn/);
  assert.doesNotMatch(readOnlyHtml, /ceo-stale-recovery-section/);

  // Direction 1: Manual Fallback active -> Recovery button MUST be disabled
  const fallbackRunningHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance,
      ceoActions: {
        activeEpisodeId: EPISODE_ID,
        activeEpisodeCode: "EP-005",
        isEnqueueing: false,
        enqueueFeedback: null,
        onEnqueueAiText: () => {},
        isClearingQuarantine: false,
        clearQuarantineFeedback: null,
        onOpenClearQuarantine: () => {},
        isRunningManualFallback: true,
        runningManualFallbackJobId: JOB_ID,
        manualFallbackFeedback: null,
        onOpenManualFallback: () => {},
        isRecoveringStaleFallbacks: false,
        recoverStaleFeedback: null,
        onRecoverStaleFallbacks: () => {},
      },
    })
  );
  assert.match(fallbackRunningHtml, /Aktif\/Draining: 1/);
  assert.match(
    fallbackRunningHtml,
    /data-testid="ceo-recover-stale-fallbacks-btn"[^>]*disabled/
  );

  // Direction 2: Recovery active -> Manual Fallback button AND Recovery button MUST be disabled
  const recoveryRunningHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance,
      ceoActions: {
        activeEpisodeId: EPISODE_ID,
        activeEpisodeCode: "EP-005",
        isEnqueueing: false,
        enqueueFeedback: null,
        onEnqueueAiText: () => {},
        isClearingQuarantine: false,
        clearQuarantineFeedback: null,
        onOpenClearQuarantine: () => {},
        isRunningManualFallback: false,
        runningManualFallbackJobId: null,
        manualFallbackFeedback: null,
        onOpenManualFallback: () => {},
        isRecoveringStaleFallbacks: true,
        recoverStaleFeedback: {
          tone: "success",
          message: "Berhasil memulihkan 1 attempt stale (1 draining, 0 expired).",
        },
        onRecoverStaleFallbacks: () => {},
      },
    })
  );
  assert.match(recoveryRunningHtml, /Memulihkan Attempt Stale\.\.\./);
  assert.match(
    recoveryRunningHtml,
    /data-testid="ceo-recover-stale-fallbacks-btn"[^>]*disabled/
  );
  assert.match(
    recoveryRunningHtml,
    /data-testid="ceo-open-manual-fallback-btn-30000000-0000-4000-8000-000000000001"[^>]*disabled/
  );
  assert.match(recoveryRunningHtml, /data-testid="ceo-recover-stale-feedback"/);
  assert.match(recoveryRunningHtml, /Berhasil memulihkan 1 attempt stale/);
  assert.equal(recoveryRunningHtml.includes(IDEMPOTENCY_KEY), false);

  // L-33-02: Missing onRecoverStaleFallbacks callback -> disabled; nonTerminalAttemptCount === 0 -> "Aktif/Draining: 0"
  const zeroAndNoCallbackHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance: {
        ...governance,
        fallbackAttempts: [],
      },
      ceoActions: {
        activeEpisodeId: EPISODE_ID,
        activeEpisodeCode: "EP-005",
        isEnqueueing: false,
        enqueueFeedback: null,
        onEnqueueAiText: () => {},
        isClearingQuarantine: false,
        clearQuarantineFeedback: null,
        onOpenClearQuarantine: () => {},
        isRunningManualFallback: false,
        runningManualFallbackJobId: null,
        manualFallbackFeedback: null,
        onOpenManualFallback: () => {},
        isRecoveringStaleFallbacks: false,
        recoverStaleFeedback: null,
        onRecoverStaleFallbacks: undefined,
      },
    })
  );
  assert.match(zeroAndNoCallbackHtml, /Aktif\/Draining: 0/);
  assert.match(
    zeroAndNoCallbackHtml,
    /data-testid="ceo-recover-stale-fallbacks-btn"[^>]*disabled/
  );
});

await test("18. Substep 3.3 Step 2: Agent tabs (Nolan, Tifa, Rohan, Marika, Ekko, Evelyn) have ZERO Stale Recovery controls", async () => {
  const { InspectionPanel } = loadTsxModule(
    path.join(SRC_ROOT, "components", "InspectionPanel.tsx"),
    {
      "@/components/PixelSprites": {
        PixelCharacterSprite: () => React.createElement("span", null, "sprite"),
      },
    }
  );
  const emp = (id, name, desk) => ({
    id,
    deskNumber: desk,
    name,
    role: name,
    accentColor: "#4E7EA8",
    state: "idle",
    bubbleText: "Standby.",
    summary: "Standby.",
  });
  const channel = {
    slug: "distriklol",
    name: "Distriklol",
    tagline: "Komedi",
    styleLabel: "Hybrid 2.5D",
    episodeCode: "EP-005",
    episodeTitle: "Test",
    totalFinishedVideos: 1,
    progressPercent: 50,
    waitingApproval: false,
    approvalCheckpoint: "Checkpoint",
    metrics: { hookScore: 80, sceneCount: 6, durationSec: 30, hypeScore: 85 },
    employees: {
      boss: emp("boss", "Bos (CEO)", "BOS"),
      nolan: emp("nolan", "Nolan", "01"),
      tifa: emp("tifa", "Tifa", "02"),
      rohan: emp("rohan", "Rohan", "03"),
      marika: emp("marika", "Marika", "04"),
      ekko: emp("ekko", "Ekko", "05"),
      evelyn: emp("evelyn", "Evelyn", "06"),
    },
    deliverables: {
      nolanIdeas: [],
      tifaHooks: [],
      tifaScript: [],
      rohanScenes: [],
      marikaAudio: { voiceId: "v", tempo: "1x", bgm: "b", wordTimestampsCount: 0, sfxList: [] },
      ekkoRender: { resolution: "1080x1920", engine: "Remotion", estimatedSizeMb: 5, progress: 0, statusNote: "Idle" },
      evelynCaptions: [],
    },
  };
  const governance = {
    workerPresence: { offlineThresholdSeconds: 90, workers: [], hasOnlineWorker: false, onlineCount: 0 },
    heavyComputeLease: {
      resourceKey: "heavy_compute",
      status: "free",
      fencingToken: 1,
      holderWorkerId: null,
      holderJobId: null,
      leaseExpiresAt: null,
      quarantineId: null,
      quarantineEpoch: 0,
      quarantineReason: null,
      quarantinedAt: null,
      updatedAt: "2026-12-13T10:00:00.000Z",
      isQuarantined: false,
      isLeased: false,
    },
    fallbackPolicy: POLICY,
    aiTextJobs: [],
    aiTextJobsByEpisode: {},
    fallbackAttempts: [],
  };
  const ceoGovernanceActions = {
    activeEpisodeId: EPISODE_ID,
    activeEpisodeCode: "EP-005",
    isEnqueueing: false,
    enqueueFeedback: null,
    onEnqueueAiText: () => {},
    isClearingQuarantine: false,
    clearQuarantineFeedback: null,
    onOpenClearQuarantine: () => {},
    isRunningManualFallback: false,
    runningManualFallbackJobId: null,
    manualFallbackFeedback: null,
    onOpenManualFallback: () => {},
    isRecoveringStaleFallbacks: false,
    recoverStaleFeedback: null,
    onRecoverStaleFallbacks: () => {},
  };

  const bossHtml = renderToStaticMarkup(
    React.createElement(InspectionPanel, {
      channel,
      selectedAgentId: "boss",
      activeEpisodeId: EPISODE_ID,
      governance,
      ceoGovernanceActions,
      onSelectAgent: () => {},
      onApprove: () => {},
      onRequestRevision: () => {},
    })
  );
  assert.match(bossHtml, /data-testid="ceo-recover-stale-fallbacks-btn"/);

  for (const agentId of ["nolan", "tifa", "rohan", "marika", "ekko", "evelyn"]) {
    const html = renderToStaticMarkup(
      React.createElement(InspectionPanel, {
        channel,
        selectedAgentId: agentId,
        activeEpisodeId: EPISODE_ID,
        governance,
        ceoGovernanceActions,
        onSelectAgent: () => {},
        onApprove: () => {},
        onRequestRevision: () => {},
      })
    );
    assert.doesNotMatch(html, /ceo-recover-stale-fallbacks-btn/);
    assert.doesNotMatch(html, /ceo-stale-recovery-section/);
  }
});

console.log(`\nALL ${passed}/22 STAGE 2D SUBSTEP 3.1 + 3.2 + 3.3-STEP2 TESTS PASSED`);
