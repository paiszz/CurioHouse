/**
 * Milestone 3.5D Stage 2B — Step 1 Offline Unit & Integration Tests
 * Target: `web/src/lib/ai/manual-fallback-runner.ts`
 *
 * 100% offline with deterministic Dependency Injection:
 * - Zero real provider HTTP calls
 * - Zero real Supabase network calls
 * - Verifies all 6 Migration 008 RPC contracts, H-01, H-02, H-03, Step 0.2 matrix,
 *   non-overlapping lease renewal, in-flight renewal drain before complete/fail,
 *   no provider rerun on RPC failure, and zero secret/prompt leakage.
 *
 * Run from `web/`:
 *   node tests/stage2b-step1-manual-fallback-runner.test.mjs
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

const runnerMod = loadTsModule(
  path.join(SRC_ROOT, "lib", "ai", "manual-fallback-runner.ts"),
  { "next/server": { NextResponse: MockNextResponse } },
  new Map()
);
const { runManualFallbackAttempt, recoverStaleManualFallbacks } = runnerMod;

// ---------------------------------------------------------------------------
// Constants & Fixtures
// ---------------------------------------------------------------------------

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const EPISODE_ID = "22222222-2222-4222-8222-222222222222";
const ATTEMPT_ID = "33333333-3333-4333-8333-333333333333";
const IDEA_ID = "44444444-4444-4444-8444-444444444444";
const SECRET_PROMPT_SENTINEL = "SUPER_SECRET_INTERNAL_SYSTEM_PROMPT_DO_NOT_LEAK";
const SECRET_USER_SENTINEL = "SUPER_SECRET_USER_PROMPT_DO_NOT_LEAK";
const CEO_SESSION_REF = "ceo:abcdef1234567890abcdef12";

function makeEnvStatus(hasAnyProvider = true) {
  return {
    providers: {
      gemini: { provider: "gemini", configured: hasAnyProvider, model: "gemini-2.5-flash" },
      groq: { provider: "groq", configured: hasAnyProvider, model: "llama-3.3-70b-versatile" },
      openrouter: { provider: "openrouter", configured: hasAnyProvider, model: "meta-llama/llama-3.3-70b-instruct:free" },
    },
    configuredCount: hasAnyProvider ? 3 : 0,
    hasAnyProvider,
  };
}

function makeSnapshot(agentId, channelSlug = "distriklol") {
  const base = {
    snapshot_version: 1,
    agent_id: agentId,
    channel_slug: channelSlug,
    model: "DEFAULT",
    system_prompt: SECRET_PROMPT_SENTINEL,
    user_prompt: SECRET_USER_SENTINEL,
  };
  if (agentId === "nolan") {
    return {
      ...base,
      validation_options: {
        channelSlug,
        existingIdeaTitles: ["Ide Lama 1"],
        hasProvidedSource: false,
      },
      domain_context: { has_provided_source: false },
    };
  }
  if (agentId === "tifa") {
    return {
      ...base,
      validation_options: { channelSlug, targetDurationSec: { min: 45, max: 60 } },
      domain_context: { idea_id: IDEA_ID },
    };
  }
  if (agentId === "rohan") {
    return {
      ...base,
      validation_options: {
        channelSlug,
        allowedCharacters:
          channelSlug === "lunavault"
            ? ["Sang Arsiparis"]
            : ["Kiko", "Bara", "Pak Kumis"],
      },
      domain_context: { channel_slug: channelSlug },
    };
  }
  return {
    ...base,
    validation_options: { channelSlug },
    domain_context: { channel_slug: channelSlug },
  };
}

function makeValidAgentOutput(agentId, channelSlug = "distriklol") {
  if (agentId === "nolan") {
    return {
      ideas: [1, 2, 3].map((i) => ({
        title: `Ide Segar Baru ${i} Untuk Episode Distriklol`,
        summary: `Ringkasan lengkap ide baru nomor ${i} untuk komedi Kiko dan Bara.`,
        sourceReference: null,
        relevanceReason: "Cocok dengan karakter channel.",
        duplicateCheck: {
          normalizedTitle: `ide segar baru ${i} untuk episode distriklol`,
          isPotentialDuplicate: false,
          matchedExistingTitle: null,
          duplicateReason: null,
        },
      })),
    };
  }
  if (agentId === "tifa") {
    return {
      hooks: [
        { label: "A", text: "Hook A super kuat!", score: 92, isWinner: true, rationale: "Cepat." },
        { label: "B", text: "Hook B lumayan oke.", score: 80, isWinner: false, rationale: "Biasa." },
        { label: "C", text: "Hook C cukup bagus.", score: 84, isWinner: false, rationale: "Oke." },
      ],
      selectedHookLabel: "A",
      hypeScore: 89,
      estimatedDurationSec: 52,
      fullScript: "Naskah penuh Kiko salah beli garam di warung Pak Kumis.",
    };
  }
  if (agentId === "rohan") {
    const character = channelSlug === "lunavault" ? "Sang Arsiparis" : "Kiko";
    return {
      scenes: [1, 2, 3].map((idx) => ({
        timeRange: `00:0${(idx - 1) * 2}-00:0${idx * 2}`,
        durationSec: 2,
        location: channelSlug === "lunavault" ? "Ruang Arsip" : "Warung Pak Kumis",
        character,
        expressionOrPose: "Kaget melihat berkas",
        camera: "Close-Up",
        highlightText: `TEKS ${idx}`,
        cameraPlan: {
          preset: "snap_zoom_in",
          holdRatio: 0.35,
          bogusField: "must_strip",
        },
      })),
    };
  }
  return {
    youtubeShorts: { seoTitle: "Judul SEO Kiko!", caption: "Caption YT Shorts", hashtags: ["#shorts"] },
    tiktok: { caption: "Caption TikTok", hashtags: ["#fyp"] },
    instagramReels: { caption: "Caption IG Reels", hashtags: ["#reels"] },
    facebookReels: { caption: "Caption FB Reels", hashtags: ["#komedi"] },
  };
}

/**
 * Simulates Migration 008 RPC state transitions faithfully (including SQL line 1493-1518
 * fail classification rules) while tracking every RPC call in order.
 */
function makeMockRpcClient({
  agentId = "rohan",
  channelSlug = "distriklol",
  claimOverride = null,
  markRunningOverride = null,
  renewOverride = null,
  completeOverride = null,
  failOverride = null,
  recoverOverride = null,
  snapshotOverride = undefined,
} = {}) {
  const rpcCalls = [];
  let attemptStatus = "none";
  let startedAt = null;

  const rpcClient = {
    rpc: async (fnName, params = {}) => {
      rpcCalls.push({ fnName, params: structuredClone(params) });

      if (fnName === "studio_claim_manual_fallback") {
        if (claimOverride) return claimOverride(params);
        attemptStatus = "claimed";
        startedAt = null;
        return {
          data: {
            idempotent_replay: false,
            attempt_id: ATTEMPT_ID,
            job_id: params.p_job_id,
            episode_id: EPISODE_ID,
            agent_id: agentId,
            attempt_number: 1,
            fallback_count: 1,
            fencing_token: 10,
            idempotency_key: params.p_idempotency_key,
            status: "claimed",
            job_status: "failed",
            lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
            per_provider_timeout_ms: 15_000,
            nominal_http_budget_seconds: 45,
            grace_period_seconds: 30,
            config_snapshot_json:
              snapshotOverride !== undefined
                ? snapshotOverride
                : makeSnapshot(agentId, channelSlug),
          },
          error: null,
        };
      }

      if (fnName === "studio_mark_manual_fallback_running") {
        if (markRunningOverride) {
          const overrideRes = await markRunningOverride(params);
          if (overrideRes?.data?.status === "running") {
            attemptStatus = "running";
            startedAt = overrideRes.data.started_at ?? new Date().toISOString();
          }
          return overrideRes;
        }
        attemptStatus = "running";
        startedAt = new Date().toISOString();
        return {
          data: {
            attempt_id: ATTEMPT_ID,
            job_id: params.p_job_id,
            fencing_token: params.p_fencing_token,
            status: "running",
            started_at: startedAt,
            lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
          },
          error: null,
        };
      }

      if (fnName === "studio_renew_manual_fallback_lease") {
        if (renewOverride) return renewOverride(params);
        return {
          data: {
            attempt_id: ATTEMPT_ID,
            job_id: params.p_job_id,
            fencing_token: params.p_fencing_token,
            status: attemptStatus,
            heartbeat_at: new Date().toISOString(),
            lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
          },
          error: null,
        };
      }

      if (fnName === "studio_complete_manual_fallback_atomic") {
        if (completeOverride) return completeOverride(params);
        attemptStatus = "completed";
        return {
          data: {
            idempotent_replay: false,
            attempt_id: ATTEMPT_ID,
            job_id: params.p_job_id,
            episode_id: EPISODE_ID,
            agent_id: agentId,
            attempt_number: 1,
            fencing_token: params.p_fencing_token,
            status: "completed",
            job_status: "completed",
            episode_status:
              agentId === "rohan" ? "waiting_script_approval" : "scripting",
            provider_used: params.p_provider_used,
          },
          error: null,
        };
      }

      if (fnName === "studio_fail_manual_fallback_attempt") {
        if (failOverride) return failOverride(params);
        // Mirror exact SQL Migration 008 lines 1494-1518!
        let nextStatus;
        let termState;
        let drainUntil = null;
        if (attemptStatus === "claimed" && startedAt === null) {
          nextStatus = "failed";
          termState = "not_started";
        } else if (
          attemptStatus === "running" &&
          params.p_provider_termination_confirmed === true &&
          (params.p_error_code === "validation_failed" ||
            params.p_error_code === "provider_http_error")
        ) {
          nextStatus = "failed";
          termState = "confirmed_stopped";
        } else {
          nextStatus = "draining";
          termState = "unconfirmed";
          drainUntil = new Date(Date.now() + 75_000).toISOString();
        }
        attemptStatus = nextStatus;
        return {
          data: {
            idempotent_replay: false,
            attempt_id: ATTEMPT_ID,
            job_id: params.p_job_id,
            fencing_token: params.p_fencing_token,
            status: nextStatus,
            provider_termination_state: termState,
            drain_until: drainUntil,
            error_code: params.p_error_code,
          },
          error: null,
        };
      }

      if (fnName === "studio_recover_stale_manual_fallbacks") {
        if (recoverOverride) return recoverOverride();
        return {
          data: {
            recovered_count: 1,
            recovered_draining_count: 1,
            recovered_expired_count: 0,
            recovered_attempt_ids: [ATTEMPT_ID],
          },
          error: null,
        };
      }

      throw new Error(`Unexpected RPC call: ${fnName}`);
    },
  };

  return { rpcClient, rpcCalls };
}

function makeBaseParams(overrides = {}) {
  return {
    jobId: JOB_ID,
    idempotencyKey: "idem-stage2b-000001",
    ceoFallbackApproved: true,
    ceoSessionRef: CEO_SESSION_REF,
    reason: "Worker lokal gagal; CEO menyetujui fallback 3-tier manual.",
    ...overrides,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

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
  "1. Happy path all 4 agents (Nolan, Tifa, Rohan Distriklol sanitize & LunaVault strip, Evelyn) with ZERO direct writes",
  async () => {
    const cases = [
      ["nolan", "distriklol"],
      ["tifa", "distriklol"],
      ["rohan", "distriklol"],
      ["rohan", "lunavault"],
      ["evelyn", "distriklol"],
    ];

    for (const [agentId, channelSlug] of cases) {
      const { rpcClient, rpcCalls } = makeMockRpcClient({ agentId, channelSlug });
      let receivedTimeoutMs = null;

      const res = await runManualFallbackAttempt(makeBaseParams(), {
        rpcClient,
        getAiEnvStatusImpl: () => makeEnvStatus(true),
        generateStructuredJsonImpl: async (opts) => {
          receivedTimeoutMs = opts.timeoutMs;
          const valid = opts.validate(makeValidAgentOutput(agentId, channelSlug));
          assert.equal(valid.valid, true, `${agentId}/${channelSlug} output must validate`);
          return {
            ok: true,
            data: valid.value,
            metadata: {
              providerUsed: opts.providers[0],
              modelUsed: "gemini-2.5-flash",
              attempts: [{ provider: opts.providers[0], model: "gemini-2.5-flash", ok: true, statusCode: 200, latencyMs: 120 }],
              fallbackUsed: false,
              latencyMs: 120,
            },
          };
        },
      });

      assert.equal(res.ok, true);
      assert.equal(res.idempotent_replay, false);
      assert.equal(res.provider_used, "gemini");
      assert.equal(receivedTimeoutMs, 15_000, "Must use per_provider_timeout_ms from DB policy");
      assert.deepEqual(
        rpcCalls.map((c) => c.fnName),
        [
          "studio_claim_manual_fallback",
          "studio_mark_manual_fallback_running",
          "studio_complete_manual_fallback_atomic",
        ]
      );

      // Verify Rohan Distriklol cameraPlan sanitization vs LunaVault stripping
      if (agentId === "rohan") {
        const domainPayload = rpcCalls[2].params.p_domain_payload_json;
        if (channelSlug === "distriklol") {
          assert.equal(domainPayload.storyboard_json[0].cameraPlan.preset, "snap_zoom_in");
          assert.equal("bogusField" in domainPayload.storyboard_json[0].cameraPlan, false);
        } else {
          assert.equal("cameraPlan" in domainPayload.storyboard_json[0], false);
        }
      }

      // Security: no prompt or secret leakage in returned object
      const serialized = JSON.stringify(res);
      assert.ok(!serialized.includes(SECRET_PROMPT_SENTINEL));
      assert.ok(!serialized.includes(SECRET_USER_SENTINEL));
    }
  }
);

await runTest(
  "2. Idempotent replay (completed): returns exact SQL metadata with ZERO provider calls and ZERO mark_running/complete/fail",
  async () => {
    const { rpcClient, rpcCalls } = makeMockRpcClient({
      claimOverride: async (params) => ({
        data: {
          idempotent_replay: true,
          attempt_id: ATTEMPT_ID,
          job_id: params.p_job_id,
          episode_id: EPISODE_ID,
          agent_id: "tifa",
          attempt_number: 1,
          fallback_count: 1,
          fencing_token: 10,
          idempotency_key: params.p_idempotency_key,
          status: "completed",
          job_status: "completed",
          provider_used: "groq",
          per_provider_timeout_ms: 15_000,
          nominal_http_budget_seconds: 45,
          grace_period_seconds: 30,
        },
        error: null,
      }),
    });

    let providerCalls = 0;
    const res = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async () => {
        providerCalls += 1;
        throw new Error("Must never call provider on idempotent replay");
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.idempotent_replay, true);
    assert.equal(res.provider_used, "groq");
    assert.equal(providerCalls, 0);
    assert.deepEqual(rpcCalls.map((c) => c.fnName), ["studio_claim_manual_fallback"]);
  }
);

await runTest(
  "3. No provider runs before mark_running; invalid snapshot & hasAnyProvider=false fail while claimed (not_started)",
  async () => {
    // Case A: mark_running RPC fails -> 0 provider calls
    let providerCallsA = 0;
    const mockA = makeMockRpcClient({
      markRunningOverride: async () => ({
        data: null,
        error: { code: "P0409", message: "CONFLICT_STALE_FALLBACK_ATTEMPT" },
      }),
    });
    const resA = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockA.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async () => {
        providerCallsA += 1;
        throw new Error("Must not run provider if mark_running failed");
      },
    });
    assert.equal(resA.ok, false);
    assert.equal(resA.kind, "rpc_error");
    assert.equal(resA.stage, "mark_running");
    assert.equal(providerCallsA, 0);

    // Case B: hasAnyProvider === false before mark_running -> claimed -> failed/not_started, 0 HTTP telemetry
    let providerCallsB = 0;
    const mockB = makeMockRpcClient();
    const resB = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockB.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(false),
      generateStructuredJsonImpl: async () => {
        providerCallsB += 1;
        throw new Error("Must not run provider when hasAnyProvider=false");
      },
    });
    assert.equal(resB.ok, false);
    assert.equal(resB.kind, "controlled_failure");
    assert.equal(resB.httpStatus, 503);
    assert.equal(resB.attempt_status, "failed");
    assert.equal(resB.provider_termination_state, "not_started");
    assert.deepEqual(resB.attempts, []);
    assert.equal(providerCallsB, 0);
    assert.deepEqual(mockB.rpcCalls.map((c) => c.fnName), [
      "studio_claim_manual_fallback",
      "studio_fail_manual_fallback_attempt",
    ]);
    assert.equal(mockB.rpcCalls[1].params.p_error_code, "no_providers_configured");
    assert.equal(mockB.rpcCalls[1].params.p_provider_termination_confirmed, true);

    // Case C: Corrupt snapshot before mark_running -> claimed -> failed/not_started
    const mockC = makeMockRpcClient({ snapshotOverride: { agent_id: "rohan" } });
    const resC = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockC.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
    });
    assert.equal(resC.ok, false);
    assert.equal(resC.attempt_status, "failed");
    assert.equal(resC.provider_termination_state, "not_started");
    assert.equal(mockC.rpcCalls[1].params.p_error_code, "invalid_config_snapshot");
  }
);

await runTest(
  "4. Step 0.2 Rule #2: all providers skipped with missing_api_key AFTER running -> failed/confirmed_stopped with NO fabricated HTTP statusCode",
  async () => {
    const { rpcClient, rpcCalls } = makeMockRpcClient();
    const res = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => ({
        ok: false,
        code: "NO_PROVIDERS_CONFIGURED",
        error: "Missing key",
        metadata: {
          providerUsed: null,
          modelUsed: null,
          attempts: [{ provider: opts.providers[0], model: "m", ok: false, reason: "missing_api_key", latencyMs: 0 }],
          fallbackUsed: false,
          latencyMs: 0,
        },
      }),
    });

    assert.equal(res.ok, false);
    assert.equal(res.kind, "controlled_failure");
    assert.equal(res.attempt_status, "failed");
    assert.equal(res.provider_termination_state, "confirmed_stopped");
    assert.equal(res.attempts.length, 3);
    for (const a of res.attempts) {
      assert.equal(a.reason, "missing_api_key");
      assert.equal("statusCode" in a, false, "Must NOT fabricate HTTP statusCode");
    }
    const failCall = rpcCalls.find((c) => c.fnName === "studio_fail_manual_fallback_attempt");
    assert.equal(failCall.params.p_error_code, "provider_http_error");
    assert.equal(failCall.params.p_provider_termination_confirmed, true);
  }
);

await runTest(
  "5. Definitive HTTP error & validation_failed MAY advance serial chain; all definitive failures -> failed/confirmed_stopped",
  async () => {
    // Case A: Gemini 429 rate_limit -> Groq validation_failed -> OpenRouter succeeds!
    const visitedA = [];
    const mockA = makeMockRpcClient({ agentId: "evelyn" });
    const resA = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockA.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => {
        const p = opts.providers[0];
        visitedA.push(p);
        if (p === "gemini") {
          return {
            ok: false,
            code: "ALL_PROVIDERS_FAILED",
            error: "429",
            metadata: {
              providerUsed: null,
              modelUsed: null,
              attempts: [{ provider: "gemini", model: "g", ok: false, statusCode: 429, reason: "rate_limit", latencyMs: 50 }],
              fallbackUsed: false,
              latencyMs: 50,
            },
          };
        }
        if (p === "groq") {
          opts.validate({ broken: true });
          return {
            ok: false,
            code: "ALL_PROVIDERS_FAILED",
            error: "validation",
            metadata: {
              providerUsed: null,
              modelUsed: null,
              attempts: [{ provider: "groq", model: "q", ok: false, statusCode: 200, reason: "validation_failed", latencyMs: 80 }],
              fallbackUsed: false,
              latencyMs: 80,
            },
          };
        }
        const v = opts.validate(makeValidAgentOutput("evelyn"));
        return {
          ok: true,
          data: v.value,
          metadata: {
            providerUsed: "openrouter",
            modelUsed: "o",
            attempts: [{ provider: "openrouter", model: "o", ok: true, statusCode: 200, latencyMs: 100 }],
            fallbackUsed: false,
            latencyMs: 100,
          },
        };
      },
    });
    assert.deepEqual(visitedA, ["gemini", "groq", "openrouter"]);
    assert.equal(resA.ok, true);
    assert.equal(resA.provider_used, "openrouter");

    // Case B: All 3 return definitive HTTP 500 -> failed/confirmed_stopped (`provider_http_error`)
    const mockB = makeMockRpcClient();
    const resB = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockB.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => ({
        ok: false,
        code: "ALL_PROVIDERS_FAILED",
        error: "500",
        metadata: {
          providerUsed: null,
          modelUsed: null,
          attempts: [{ provider: opts.providers[0], model: "m", ok: false, statusCode: 500, reason: "server_error", latencyMs: 30 }],
          fallbackUsed: false,
          latencyMs: 30,
        },
      }),
    });
    assert.equal(resB.ok, false);
    assert.equal(resB.attempt_status, "failed");
    assert.equal(resB.provider_termination_state, "confirmed_stopped");
    assert.equal(mockB.rpcCalls[2].params.p_error_code, "provider_http_error");
    assert.equal(mockB.rpcCalls[2].params.p_provider_termination_confirmed, true);

    // Case C: All 3 fail validation_failed -> failed/confirmed_stopped (`validation_failed`)
    const mockC = makeMockRpcClient();
    const resC = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockC.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => ({
        ok: false,
        code: "ALL_PROVIDERS_FAILED",
        error: "bad schema",
        metadata: {
          providerUsed: null,
          modelUsed: null,
          attempts: [{ provider: opts.providers[0], model: "m", ok: false, statusCode: 200, reason: "validation_failed", latencyMs: 30 }],
          fallbackUsed: false,
          latencyMs: 30,
        },
      }),
    });
    assert.equal(resC.ok, false);
    assert.equal(resC.httpStatus, 422);
    assert.equal(resC.attempt_status, "failed");
    assert.equal(resC.provider_termination_state, "confirmed_stopped");
    assert.equal(mockC.rpcCalls[2].params.p_error_code, "validation_failed");
    assert.equal(mockC.rpcCalls[2].params.p_provider_termination_confirmed, true);
  }
);

await runTest(
  "6. H-01: timeout, network_error, and unreadable_response IMMEDIATELY stop provider chain and enter draining",
  async () => {
    for (const [reason, expectedCode] of [
      ["timeout", "provider_timeout"],
      ["network_error", "provider_network_error"],
      ["unreadable_response", "provider_network_error"],
    ]) {
      const visited = [];
      const { rpcClient, rpcCalls } = makeMockRpcClient();
      const res = await runManualFallbackAttempt(makeBaseParams(), {
        rpcClient,
        getAiEnvStatusImpl: () => makeEnvStatus(true),
        generateStructuredJsonImpl: async (opts) => {
          visited.push(opts.providers[0]);
          return {
            ok: false,
            code: "ALL_PROVIDERS_FAILED",
            error: reason,
            metadata: {
              providerUsed: null,
              modelUsed: null,
              attempts: [{ provider: opts.providers[0], model: "m", ok: false, reason, latencyMs: 15000 }],
              fallbackUsed: false,
              latencyMs: 15000,
            },
          };
        },
      });

      assert.deepEqual(
        visited,
        ["gemini"],
        `${reason} MUST stop chain immediately without calling groq/openrouter`
      );
      assert.equal(res.ok, false);
      assert.equal(res.attempt_status, "draining");
      assert.equal(res.provider_termination_state, "unconfirmed");
      assert.ok(res.drain_until);
      const failCall = rpcCalls.find((c) => c.fnName === "studio_fail_manual_fallback_attempt");
      assert.equal(failCall.params.p_error_code, expectedCode);
      assert.equal(failCall.params.p_provider_termination_confirmed, false);
    }
  }
);

await runTest(
  "7. H-03: sequential lease renewal never overlaps, awaits in-flight renewal before complete/fail, and lease loss blocks complete & stops chain",
  async () => {
    // Part A: Non-overlapping renewal + complete awaits in-flight renewal
    let activeRenewals = 0;
    let maxConcurrentRenewals = 0;
    let renewalCount = 0;
    const timeline = [];

    const mockA = makeMockRpcClient({
      agentId: "evelyn",
      renewOverride: async () => {
        renewalCount += 1;
        activeRenewals += 1;
        maxConcurrentRenewals = Math.max(maxConcurrentRenewals, activeRenewals);
        timeline.push(`renew_start_${renewalCount}`);
        await sleep(35);
        timeline.push(`renew_end_${renewalCount}`);
        activeRenewals -= 1;
        return { data: { status: "running" }, error: null };
      },
      completeOverride: async (params) => {
        timeline.push("complete_called");
        assert.equal(activeRenewals, 0, "complete MUST NOT run while renewal is in-flight");
        return {
          data: {
            idempotent_replay: false,
            attempt_id: ATTEMPT_ID,
            job_id: params.p_job_id,
            status: "completed",
            job_status: "completed",
            provider_used: params.p_provider_used,
          },
          error: null,
        };
      },
    });

    const resA = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockA.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      leaseRenewIntervalMs: 15,
      generateStructuredJsonImpl: async (opts) => {
        await sleep(80);
        const v = opts.validate(makeValidAgentOutput("evelyn"));
        return {
          ok: true,
          data: v.value,
          metadata: {
            providerUsed: "gemini",
            modelUsed: "g",
            attempts: [{ provider: "gemini", model: "g", ok: true, statusCode: 200, latencyMs: 80 }],
            fallbackUsed: false,
            latencyMs: 80,
          },
        };
      },
    });
    assert.equal(resA.ok, true);
    assert.ok(renewalCount >= 1);
    assert.equal(maxConcurrentRenewals, 1, "Renewals MUST never overlap");
    const lastRenewEnd = timeline.lastIndexOf(`renew_end_${renewalCount}`);
    const completeIdx = timeline.indexOf("complete_called");
    assert.ok(completeIdx > lastRenewEnd, `Expected complete after last renew_end: ${timeline.join(",")}`);

    // Part B: Lease loss on in-flight renewal right as provider succeeds -> MUST NOT complete, enters draining!
    const mockB = makeMockRpcClient({
      agentId: "evelyn",
      renewOverride: async () => {
        await sleep(25);
        return { data: null, error: { code: "P0409", message: "CONFLICT_STALE_FALLBACK_ATTEMPT" } };
      },
    });

    const resB = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockB.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      leaseRenewIntervalMs: 10,
      generateStructuredJsonImpl: async (opts) => {
        await sleep(20);
        const v = opts.validate(makeValidAgentOutput("evelyn"));
        return {
          ok: true,
          data: v.value,
          metadata: {
            providerUsed: "gemini",
            modelUsed: "g",
            attempts: [{ provider: "gemini", model: "g", ok: true, statusCode: 200, latencyMs: 20 }],
            fallbackUsed: false,
            latencyMs: 20,
          },
        };
      },
    });
    assert.equal(resB.ok, false);
    assert.equal(resB.attempt_status, "draining");
    assert.equal(
      mockB.rpcCalls.filter((c) => c.fnName === "studio_complete_manual_fallback_atomic").length,
      0,
      "MUST NEVER call complete after lease loss"
    );
    const failB = mockB.rpcCalls.find((c) => c.fnName === "studio_fail_manual_fallback_attempt");
    assert.equal(failB.params.p_error_code, "lease_lost");
    assert.equal(failB.params.p_provider_termination_confirmed, false);
  }
);

await runTest(
  "8. Request abort stops provider chain immediately and enters draining",
  async () => {
    const controller = new AbortController();
    const visited = [];
    const { rpcClient, rpcCalls } = makeMockRpcClient();

    const res = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient,
      signal: controller.signal,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => {
        visited.push(opts.providers[0]);
        controller.abort();
        return {
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: "429",
          metadata: {
            providerUsed: null,
            modelUsed: null,
            attempts: [{ provider: "gemini", model: "g", ok: false, statusCode: 429, reason: "rate_limit", latencyMs: 10 }],
            fallbackUsed: false,
            latencyMs: 10,
          },
        };
      },
    });

    assert.deepEqual(visited, ["gemini"], "Abort MUST stop chain immediately");
    assert.equal(res.ok, false);
    assert.equal(res.attempt_status, "draining");
    const failCall = rpcCalls.find((c) => c.fnName === "studio_fail_manual_fallback_attempt");
    assert.equal(failCall.params.p_error_code, "request_aborted");
    assert.equal(failCall.params.p_provider_termination_confirmed, false);
  }
);

await runTest(
  "9. RPC completion failure & RPC fail-report failure NEVER re-run provider; recoverStaleManualFallbacks works & fails closed",
  async () => {
    // Part A: complete RPC returns P0409 -> provider called exactly once
    let callsA = 0;
    const mockA = makeMockRpcClient({
      agentId: "evelyn",
      completeOverride: async () => ({
        data: null,
        error: { code: "P0409", message: "CONFLICT_STALE_FALLBACK_ATTEMPT" },
      }),
    });
    const resA = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockA.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => {
        callsA += 1;
        const v = opts.validate(makeValidAgentOutput("evelyn"));
        return {
          ok: true,
          data: v.value,
          metadata: {
            providerUsed: "gemini",
            modelUsed: "g",
            attempts: [{ provider: "gemini", model: "g", ok: true, statusCode: 200, latencyMs: 20 }],
            fallbackUsed: false,
            latencyMs: 20,
          },
        };
      },
    });
    assert.equal(resA.ok, false);
    assert.equal(resA.kind, "rpc_error");
    assert.equal(resA.stage, "complete");
    assert.equal(callsA, 1);

    // Part B: fail RPC returns error -> provider NOT re-run
    let callsB = 0;
    const mockB = makeMockRpcClient({
      failOverride: async () => ({
        data: null,
        error: { code: "P0409", message: "CONFLICT_STALE_FALLBACK_ATTEMPT" },
      }),
    });
    const resB = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockB.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => {
        callsB += 1;
        return {
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: "timeout",
          metadata: {
            providerUsed: null,
            modelUsed: null,
            attempts: [{ provider: opts.providers[0], model: "g", ok: false, reason: "timeout", latencyMs: 15000 }],
            fallbackUsed: false,
            latencyMs: 15000,
          },
        };
      },
    });
    assert.equal(resB.ok, false);
    assert.equal(resB.kind, "rpc_error");
    assert.equal(resB.stage, "fail");
    assert.equal(callsB, 1);

    // Part C: recoverStaleManualFallbacks valid & invalid non-object response
    const mockRecOk = makeMockRpcClient();
    const recOk = await recoverStaleManualFallbacks(mockRecOk.rpcClient);
    assert.equal(recOk.ok, true);
    assert.equal(recOk.recovered_count, 1);

    const mockRecBad = makeMockRpcClient({
      recoverOverride: async () => ({ data: null, error: null }),
    });
    const recBad = await recoverStaleManualFallbacks(mockRecBad.rpcClient);
    assert.equal(recBad.ok, false);
    assert.equal(recBad.kind, "invalid_response");
  }
);

await runTest(
  "10. Gap 1 — Nolan CONFLICT_DUPLICATE_IDEAS: advances chain on duplicate batch and returns 409 CONFLICT_DUPLICATE_IDEAS (confirmed_stopped) if all providers duplicate",
  async () => {
    const dupOutput = {
      ideas: [1, 2, 3].map((i) => ({
        title: `Ide Lama ${i}`,
        summary: `Ringkasan duplikat ${i}`,
        sourceReference: null,
        relevanceReason: "Cocok.",
        duplicateCheck: {
          normalizedTitle: `ide lama ${i}`,
          isPotentialDuplicate: false,
          matchedExistingTitle: null,
          duplicateReason: null,
        },
      })),
    };
    const dupSnapshot = {
      ...makeSnapshot("nolan", "distriklol"),
      validation_options: {
        channelSlug: "distriklol",
        existingIdeaTitles: ["Ide Lama 1", "Ide Lama 2", "Ide Lama 3"],
        hasProvidedSource: false,
      },
    };

    const visited = [];
    const { rpcClient, rpcCalls } = makeMockRpcClient({
      agentId: "nolan",
      snapshotOverride: dupSnapshot,
    });

    const res = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => {
        const p = opts.providers[0];
        visited.push(p);
        const check = opts.validate(dupOutput);
        assert.equal(check.valid, false);
        return {
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: check.reason,
          metadata: {
            providerUsed: null,
            modelUsed: null,
            attempts: [{ provider: p, model: "m", ok: false, statusCode: 200, reason: "validation_failed", latencyMs: 40 }],
            fallbackUsed: false,
            latencyMs: 40,
          },
        };
      },
    });

    assert.deepEqual(visited, ["gemini", "groq", "openrouter"]);
    assert.equal(res.ok, false);
    assert.equal(res.kind, "controlled_failure");
    assert.equal(res.httpStatus, 409);
    assert.equal(res.code, "CONFLICT_DUPLICATE_IDEAS");
    assert.equal(res.attempt_status, "failed");
    assert.equal(res.provider_termination_state, "confirmed_stopped");
    const failCall = rpcCalls.find((c) => c.fnName === "studio_fail_manual_fallback_attempt");
    assert.equal(failCall.params.p_error_code, "validation_failed");
    assert.equal(failCall.params.p_provider_termination_confirmed, true);
  }
);

await runTest(
  "11. Gap 2 — Uncaught exception from generateStructuredJsonImpl IMMEDIATELY stops chain and enters draining",
  async () => {
    const visited = [];
    const { rpcClient, rpcCalls } = makeMockRpcClient();

    const res = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => {
        visited.push(opts.providers[0]);
        throw new Error("Unexpected crash with SECRET_API_KEY_999");
      },
    });

    assert.deepEqual(visited, ["gemini"], "Uncaught throw MUST stop chain immediately");
    assert.equal(res.ok, false);
    assert.equal(res.kind, "controlled_failure");
    assert.equal(res.httpStatus, 500);
    assert.equal(res.attempt_status, "draining");
    assert.equal(res.provider_termination_state, "unconfirmed");
    assert.ok(!JSON.stringify(res).includes("SECRET_API_KEY_999"));
    const failCall = rpcCalls.find((c) => c.fnName === "studio_fail_manual_fallback_attempt");
    assert.equal(failCall.params.p_error_code, "fallback_execution_error");
    assert.equal(failCall.params.p_provider_termination_confirmed, false);
  }
);

await runTest(
  "12. Gap 3 — Fail RPC strictly awaits in-flight lease renewal before executing",
  async () => {
    let activeRenewals = 0;
    const timeline = [];

    const { rpcClient } = makeMockRpcClient({
      renewOverride: async () => {
        activeRenewals += 1;
        timeline.push("renew_start");
        await sleep(50);
        timeline.push("renew_end");
        activeRenewals -= 1;
        return {
          data: {
            status: "running",
            lease_expires_at: new Date(Date.now() + 120_000).toISOString(),
          },
          error: null,
        };
      },
      failOverride: async (params) => {
        timeline.push("fail_called");
        assert.equal(activeRenewals, 0, "fail RPC MUST NOT run while renewal is in-flight");
        return {
          data: {
            idempotent_replay: false,
            attempt_id: ATTEMPT_ID,
            job_id: params.p_job_id,
            fencing_token: params.p_fencing_token,
            status: "draining",
            provider_termination_state: "unconfirmed",
            drain_until: new Date(Date.now() + 75_000).toISOString(),
            error_code: params.p_error_code,
          },
          error: null,
        };
      },
    });

    const res = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      leaseRenewIntervalMs: 10,
      generateStructuredJsonImpl: async (opts) => {
        await sleep(25); // renewal starts at ~10ms and finishes at ~60ms
        return {
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: "timeout",
          metadata: {
            providerUsed: null,
            modelUsed: null,
            attempts: [{ provider: opts.providers[0], model: "g", ok: false, reason: "timeout", latencyMs: 25 }],
            fallbackUsed: false,
            latencyMs: 25,
          },
        };
      },
    });

    assert.equal(res.ok, false);
    assert.equal(res.attempt_status, "draining");
    assert.ok(timeline.includes("renew_start"));
    assert.ok(timeline.includes("renew_end"));
    assert.ok(
      timeline.indexOf("fail_called") > timeline.lastIndexOf("renew_end"),
      `Expected fail_called after renew_end, got: ${timeline.join(" -> ")}`
    );
  }
);

await runTest(
  "13. Gap 4 — Lease loss during definitive Provider #1 failure stops Provider #2 from ever running",
  async () => {
    const visited = [];
    const { rpcClient, rpcCalls } = makeMockRpcClient({
      renewOverride: async () => ({
        data: null,
        error: { code: "P0409", message: "CONFLICT_STALE_FALLBACK_ATTEMPT" },
      }),
    });

    const res = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      leaseRenewIntervalMs: 10,
      generateStructuredJsonImpl: async (opts) => {
        visited.push(opts.providers[0]);
        await sleep(30); // allows renewal to fire & fail during Provider #1
        return {
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: "429",
          metadata: {
            providerUsed: null,
            modelUsed: null,
            attempts: [{ provider: opts.providers[0], model: "g", ok: false, statusCode: 429, reason: "rate_limit", latencyMs: 30 }],
            fallbackUsed: false,
            latencyMs: 30,
          },
        };
      },
    });

    assert.deepEqual(visited, ["gemini"], "Lease loss MUST prevent groq/openrouter from running");
    assert.equal(res.ok, false);
    assert.equal(res.attempt_status, "draining");
    const failCall = rpcCalls.find((c) => c.fnName === "studio_fail_manual_fallback_attempt");
    assert.equal(failCall.params.p_error_code, "lease_lost");
    assert.equal(failCall.params.p_provider_termination_confirmed, false);
  }
);

await runTest(
  "14. Gap 5 & Gap 7 — Pre-mark_running abort fails as not_started; ceoFallbackApproved=false rejects with 0 RPC calls",
  async () => {
    // Gap 5: Already aborted before mark_running -> fails while claimed (`not_started`), 0 mark_running, 0 providers
    const controller = new AbortController();
    controller.abort();
    let providerCalls = 0;
    const mockAbort = makeMockRpcClient();

    const resAbort = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockAbort.rpcClient,
      signal: controller.signal,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async () => {
        providerCalls += 1;
        throw new Error("Must never invoke provider on pre-mark_running abort");
      },
    });
    assert.equal(resAbort.ok, false);
    assert.equal(resAbort.attempt_status, "failed");
    assert.equal(resAbort.provider_termination_state, "not_started");
    assert.equal(providerCalls, 0);
    assert.deepEqual(mockAbort.rpcCalls.map((c) => c.fnName), [
      "studio_claim_manual_fallback",
      "studio_fail_manual_fallback_attempt",
    ]);

    // Gap 7: ceoFallbackApproved=false -> 409 CONFLICT_CEO_APPROVAL_REQUIRED with 0 RPC calls & 0 provider calls
    const mockUnapproved = makeMockRpcClient();
    const resUnapproved = await runManualFallbackAttempt(
      makeBaseParams({ ceoFallbackApproved: false }),
      {
        rpcClient: mockUnapproved.rpcClient,
        getAiEnvStatusImpl: () => makeEnvStatus(true),
        generateStructuredJsonImpl: async () => {
          throw new Error("Must never invoke provider without CEO approval");
        },
      }
    );
    assert.equal(resUnapproved.ok, false);
    assert.equal(resUnapproved.httpStatus, 409);
    assert.equal(resUnapproved.code, "CONFLICT_CEO_APPROVAL_REQUIRED");
    assert.equal(mockUnapproved.rpcCalls.length, 0);
  }
);

await runTest(
  "15. Gap 6 (M-2B-01 & M-2B-02) — Transport throws & malformed/wrong-status RPC responses fail closed with zero secret leakage & zero auto-retry/auto-fail",
  async () => {
    // A. Claim transport throw -> controlled 500 RPC_TRANSPORT_ERROR, 0 providers, no raw error leak
    let provClaim = 0;
    const mockClaimThrow = makeMockRpcClient({
      claimOverride: async () => {
        throw new Error("ECONNRESET secret_db_password_123");
      },
    });
    const resClaimThrow = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockClaimThrow.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async () => {
        provClaim += 1;
        throw new Error("Must not run");
      },
    });
    assert.equal(resClaimThrow.ok, false);
    assert.equal(resClaimThrow.httpStatus, 500);
    assert.equal(resClaimThrow.code, "RPC_TRANSPORT_ERROR");
    assert.equal(provClaim, 0);
    assert.ok(!JSON.stringify(resClaimThrow).includes("secret_db_password_123"));

    // B. Mark-running transport throw -> 0 providers
    let provMark = 0;
    const mockMarkThrow = makeMockRpcClient({
      markRunningOverride: async () => {
        throw new Error("socket hang up");
      },
    });
    const resMarkThrow = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockMarkThrow.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async () => {
        provMark += 1;
        throw new Error("Must not run");
      },
    });
    assert.equal(resMarkThrow.ok, false);
    assert.equal(resMarkThrow.code, "RPC_TRANSPORT_ERROR");
    assert.equal(provMark, 0);

    // C. Complete transport throw -> 1 provider call, ZERO auto-fail RPC, ZERO rerun
    let provComplete = 0;
    const mockCompThrow = makeMockRpcClient({
      agentId: "evelyn",
      completeOverride: async () => {
        throw new Error("ETIMEDOUT during commit");
      },
    });
    const resCompThrow = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockCompThrow.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => {
        provComplete += 1;
        const v = opts.validate(makeValidAgentOutput("evelyn"));
        return {
          ok: true,
          data: v.value,
          metadata: {
            providerUsed: "gemini",
            modelUsed: "g",
            attempts: [{ provider: "gemini", model: "g", ok: true, statusCode: 200, latencyMs: 15 }],
            fallbackUsed: false,
            latencyMs: 15,
          },
        };
      },
    });
    assert.equal(resCompThrow.ok, false);
    assert.equal(resCompThrow.code, "RPC_TRANSPORT_ERROR");
    assert.equal(provComplete, 1);
    assert.equal(
      mockCompThrow.rpcCalls.filter((c) => c.fnName === "studio_fail_manual_fallback_attempt").length,
      0,
      "Complete transport throw MUST NOT automatically invoke fail RPC"
    );

    // D. Fail transport throw -> controlled RPC_TRANSPORT_ERROR, 1 provider call
    let provFail = 0;
    const mockFailThrow = makeMockRpcClient({
      failOverride: async () => {
        throw new Error("network dropped on fail");
      },
    });
    const resFailThrow = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mockFailThrow.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => {
        provFail += 1;
        return {
          ok: false,
          code: "ALL_PROVIDERS_FAILED",
          error: "timeout",
          metadata: {
            providerUsed: null,
            modelUsed: null,
            attempts: [{ provider: opts.providers[0], model: "g", ok: false, reason: "timeout", latencyMs: 10 }],
            fallbackUsed: false,
            latencyMs: 10,
          },
        };
      },
    });
    assert.equal(resFailThrow.ok, false);
    assert.equal(resFailThrow.code, "RPC_TRANSPORT_ERROR");
    assert.equal(provFail, 1);

    // E. Recover transport throw -> controlled transport_error
    const mockRecThrow = makeMockRpcClient({
      recoverOverride: async () => {
        throw new Error("db unreachable");
      },
    });
    const recThrow = await recoverStaleManualFallbacks(mockRecThrow.rpcClient);
    assert.equal(recThrow.ok, false);
    assert.equal(recThrow.kind, "transport_error");

    // F. M-2B-02 strict status validation: replay with status!='completed', new claim with status!='claimed', complete with status!='completed'
    for (const badClaim of [
      null,
      [],
      "broken",
      {
        idempotent_replay: true,
        attempt_id: ATTEMPT_ID,
        job_id: JOB_ID,
        episode_id: EPISODE_ID,
        agent_id: "rohan",
        attempt_number: 1,
        fallback_count: 1,
        fencing_token: 10,
        idempotency_key: "idem-stage2b-000001",
        status: "failed",
        job_status: "failed",
        per_provider_timeout_ms: 15000,
        nominal_http_budget_seconds: 45,
        grace_period_seconds: 30,
      },
      {
        idempotent_replay: false,
        attempt_id: ATTEMPT_ID,
        job_id: JOB_ID,
        episode_id: EPISODE_ID,
        agent_id: "rohan",
        attempt_number: 1,
        fallback_count: 1,
        fencing_token: 10,
        idempotency_key: "idem-stage2b-000001",
        status: "running",
        job_status: "failed",
        per_provider_timeout_ms: 15000,
        nominal_http_budget_seconds: 45,
        grace_period_seconds: 30,
      },
    ]) {
      const m = makeMockRpcClient({ claimOverride: async () => ({ data: badClaim, error: null }) });
      const r = await runManualFallbackAttempt(makeBaseParams(), {
        rpcClient: m.rpcClient,
        getAiEnvStatusImpl: () => makeEnvStatus(true),
      });
      assert.equal(r.ok, false);
      assert.equal(r.httpStatus, 500);
      assert.equal(r.code, "INTERNAL_ERROR");
    }

    // Complete returning non-completed status -> fail closed 500 INTERNAL_ERROR
    const mBadComplete = makeMockRpcClient({
      agentId: "evelyn",
      completeOverride: async () => ({
        data: { status: "running", job_status: "failed" },
        error: null,
      }),
    });
    const rBadComplete = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient: mBadComplete.rpcClient,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async (opts) => {
        const v = opts.validate(makeValidAgentOutput("evelyn"));
        return {
          ok: true,
          data: v.value,
          metadata: {
            providerUsed: "gemini",
            modelUsed: "g",
            attempts: [{ provider: "gemini", model: "g", ok: true, statusCode: 200, latencyMs: 10 }],
            fallbackUsed: false,
            latencyMs: 10,
          },
        };
      },
    });
    assert.equal(rBadComplete.ok, false);
    assert.equal(rBadComplete.httpStatus, 500);
    assert.equal(rBadComplete.code, "INTERNAL_ERROR");
  }
);

await runTest(
  "16. L-2B-01 Adaptive lease renewal: expired or <=2s remaining lease fails closed immediately with 0 provider calls & 0 renewals",
  async () => {
    const fixedNow = Date.parse("2026-12-12T15:00:00.000Z");
    let providerCalls = 0;
    const { rpcClient, rpcCalls } = makeMockRpcClient({
      markRunningOverride: async (params) => ({
        data: {
          attempt_id: ATTEMPT_ID,
          job_id: params.p_job_id,
          fencing_token: params.p_fencing_token,
          status: "running",
          started_at: new Date(fixedNow - 119_000).toISOString(),
          // Only 1 second remaining -> <= LEASE_MIN_REMAINING_SAFETY_MS (2000ms)
          lease_expires_at: new Date(fixedNow + 1_000).toISOString(),
        },
        error: null,
      }),
    });

    const res = await runManualFallbackAttempt(makeBaseParams(), {
      rpcClient,
      nowMsImpl: () => fixedNow,
      getAiEnvStatusImpl: () => makeEnvStatus(true),
      generateStructuredJsonImpl: async () => {
        providerCalls += 1;
        throw new Error("Must never call provider when lease remaining <= safety floor");
      },
    });

    assert.equal(providerCalls, 0);
    assert.equal(res.ok, false);
    assert.equal(res.attempt_status, "draining");
    assert.equal(
      rpcCalls.filter((c) => c.fnName === "studio_renew_manual_fallback_lease").length,
      0,
      "Must NOT schedule renewal when lease is already unsafe/expired"
    );
    const failCall = rpcCalls.find((c) => c.fnName === "studio_fail_manual_fallback_attempt");
    assert.equal(failCall.params.p_error_code, "lease_lost");
    assert.equal(failCall.params.p_provider_termination_confirmed, false);
  }
);

const failed = results.filter((r) => !r.ok);
console.log(
  `\nSummary: ${results.length - failed.length} passed, ${failed.length} failed (total ${results.length})`
);
if (failed.length > 0) {
  process.exit(1);
}
