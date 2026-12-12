/**
 * Milestone 3.5D Stage 2C — Step 1 Offline Tests
 * Targets:
 * - `web/src/lib/supabase/studio-repository.ts` (`fetchStudioSnapshot`, governance DTO, fingerprint)
 * - `web/src/lib/studio-adapter.ts` (`mapSnapshotToLiveChannels`, `mapSnapshotToGovernanceView`)
 * - `web/src/lib/studio-sse.ts` (`createStudioSseStream` protocol & fingerprint-gated updates)
 *
 * 100% offline with mocked Supabase client. Verifies all 15 mandatory scenarios.
 *
 * Run from `web/`:
 *   node tests/stage2c-step1-studio-governance-snapshot.test.mjs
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

const CHANNEL_ID = "10000000-0000-4000-8000-000000000001";
const EPISODE_ID = "20000000-0000-4000-8000-000000000001";
const JOB_ID = "30000000-0000-4000-8000-000000000001";
const ATTEMPT_ID = "40000000-0000-4000-8000-000000000001";
const QUARANTINE_ID = "50000000-0000-4000-8000-000000000001";

function makeBaseDbFixtures() {
  return {
    channels: [
      {
        id: CHANNEL_ID,
        slug: "distriklol",
        name: "Distriklol",
        style_type: "hybrid_25d",
        voice_id: "id-ID-ArdiNeural",
        tone_prompt: "Komedi",
        character_manifest_json: {},
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-12T10:00:00.000Z",
      },
    ],
    agent_states: [
      {
        agent_id: "rohan",
        name: "Rohan",
        state: "error",
        bubble_text: "Job gagal.",
        current_episode_id: EPISODE_ID,
        updated_at: "2026-12-12T10:05:00.000Z",
      },
    ],
    episodes: [
      {
        id: EPISODE_ID,
        channel_id: CHANNEL_ID,
        episode_number: 12,
        status: "scripting",
        selected_script: "Skrip Kiko di warung.",
        hooks_json: [],
        storyboard_json: [],
        captions_json: [],
        audio_url: null,
        video_url: null,
        hook_score: 88,
        hype_score: 84,
        error_count: 1,
        revision_count: 0,
        created_at: "2026-12-12T09:00:00.000Z",
        updated_at: "2026-12-12T10:05:00.000Z",
      },
    ],
    ideas_ledger: [],
    worker_presence_rpc: {
      offline_threshold_seconds: 90,
      workers: [
        {
          worker_id: "worker-laptop-1",
          reported_status: "online",
          effective_status: "online",
          is_online: true,
          quarantined: false,
          last_seen_at: "2026-12-12T10:09:30.000Z",
        },
      ],
    },
    worker_resource_leases: {
      resource_key: "heavy_compute",
      status: "free",
      fencing_token: 4,
      holder_worker_id: null,
      holder_job_id: null,
      lease_expires_at: null,
      quarantine_id: null,
      quarantine_epoch: 0,
      quarantine_reason: null,
      quarantined_at: null,
      updated_at: "2026-12-12T10:05:00.000Z",
    },
    worker_jobs: [
      {
        id: JOB_ID,
        episode_id: EPISODE_ID,
        job_type: "ai_text",
        status: "failed",
        attempts: 1,
        max_attempts: 3,
        fallback_count: 0,
        locked_by: null,
        last_error: "CLI exit 1",
        provider_used: "antigravity_cli",
        payload_json: {
          agent_id: "rohan",
          secret_prompt_sentinel: "DO_NOT_LEAK_PROMPT_TEXT",
        },
        // Even if mock accidentally carried forbidden columns, explicit projection & mapper must exclude them
        config_snapshot_json: { system_prompt: "DO_NOT_LEAK_SNAPSHOT" },
        result_json: { raw: "DO_NOT_LEAK_RESULT" },
        fencing_token: 999,
        finalized_fencing_token: 999,
        logs: "DO_NOT_LEAK_LOGS",
        created_at: "2026-12-12T10:00:00.000Z",
        updated_at: "2026-12-12T10:05:00.000Z",
      },
    ],
    worker_fallback_attempts: [
      {
        attempt_id: ATTEMPT_ID,
        job_id: JOB_ID,
        episode_id: EPISODE_ID,
        agent_id: "rohan",
        attempt_number: 1,
        status: "failed",
        provider_termination_state: "confirmed_stopped",
        provider_used: "gemini",
        lease_expires_at: "2026-12-12T10:08:00.000Z",
        drain_until: null,
        error_code: "provider_http_error",
        error_message: "Provider 429 rate limit",
        claimed_at: "2026-12-12T10:06:00.000Z",
        started_at: "2026-12-12T10:06:01.000Z",
        finished_at: "2026-12-12T10:06:05.000Z",
        updated_at: "2026-12-12T10:06:05.000Z",
        // Forbidden fields must NEVER pass into DTO
        idempotency_key: "DO_NOT_LEAK_IDEM_KEY",
        ceo_session_ref: "ceo:DO_NOT_LEAK_SESSION_REF",
        ceo_approval_reason: "DO_NOT_LEAK_APPROVAL_REASON",
        fencing_token: 777,
        result_json: { raw: "DO_NOT_LEAK_FALLBACK_RESULT" },
      },
    ],
    worker_fallback_policy: {
      policy_key: "manual_3tier",
      per_provider_timeout_seconds: 15,
      provider_count: 3,
      nominal_http_budget_seconds: 45,
      default_lease_ttl_seconds: 120,
      grace_period_seconds: 30,
      updated_at: "2026-12-12T00:00:00.000Z",
    },
  };
}

function makeHarness({
  fixtures = makeBaseDbFixtures(),
  errors = {},
} = {}) {
  const selectCalls = [];
  const eqCalls = [];
  const rpcCalls = [];

  const makeChain = (table) => {
    const chain = {
      select: (cols) => {
        selectCalls.push({ table, cols });
        return chain;
      },
      eq: (col, val) => {
        eqCalls.push({ table, col, val });
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      maybeSingle: () => {
        if (errors[table]) {
          return Promise.resolve({ data: null, error: errors[table] });
        }
        return Promise.resolve({ data: fixtures[table], error: null });
      },
      then: (resolve, reject) => {
        if (errors[table]) {
          return Promise.resolve({ data: null, error: errors[table] }).then(resolve, reject);
        }
        return Promise.resolve({ data: fixtures[table], error: null }).then(resolve, reject);
      },
    };
    for (const writeMethod of ["insert", "update", "upsert", "delete"]) {
      chain[writeMethod] = () => {
        throw new Error(`FORBIDDEN_WRITE:${table}.${writeMethod}`);
      };
    }
    return chain;
  };

  const mockSupabaseServer = {
    createSupabaseAdminClient: () => ({
      from: (table) => makeChain(table),
      rpc: async (fnName, params) => {
        rpcCalls.push({ fnName, params });
        if (errors[fnName]) {
          return { data: null, error: errors[fnName] };
        }
        if (fnName === "worker_get_presence_status") {
          return { data: fixtures.worker_presence_rpc, error: null };
        }
        throw new Error(`Unexpected RPC: ${fnName}`);
      },
    }),
  };

  const cache = new Map();
  const overrides = { "@/lib/supabase/server": mockSupabaseServer };
  const repo = loadTsModule(
    path.join(SRC_ROOT, "lib/supabase/studio-repository.ts"),
    overrides,
    cache
  );
  const adapter = loadTsModule(
    path.join(SRC_ROOT, "lib/studio-adapter.ts"),
    overrides,
    cache
  );
  const sse = loadTsModule(
    path.join(SRC_ROOT, "lib/studio-sse.ts"),
    overrides,
    cache
  );

  return { repo, adapter, sse, selectCalls, eqCalls, rpcCalls };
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
  "1-3, 5, 8, 9. Core backward compatibility + Worker Presence (RPC 90s), Heavy Compute Lease, AI Text Jobs, Fallback Attempts & Policy mapped with explicit projections",
  async () => {
    const h = makeHarness();
    const snap = await h.repo.fetchStudioSnapshot();

    // Backward-compatible core snapshot fields
    assert.equal(snap.ok, true);
    assert.equal(snap.mode, "live");
    assert.equal(snap.channels.length, 1);
    assert.equal(snap.channels[0].slug, "distriklol");
    assert.equal(snap.employees.rohan.state, "error");

    const liveChannels = h.adapter.mapSnapshotToLiveChannels(snap);
    assert.equal(liveChannels.distriklol.latestEpisodeId, EPISODE_ID);

    // RPC worker_get_presence_status(null, 90) called
    assert.equal(h.rpcCalls.length, 1);
    assert.equal(h.rpcCalls[0].fnName, "worker_get_presence_status");
    assert.deepEqual(h.rpcCalls[0].params, {
      p_worker_id: null,
      p_offline_threshold_seconds: 90,
    });
    assert.equal(snap.governance.workerPresence.offlineThresholdSeconds, 90);
    assert.equal(snap.governance.workerPresence.workers[0].isOnline, true);

    // Explicit column projections (NEVER select("*") on governance tables)
    for (const govTable of [
      "worker_resource_leases",
      "worker_jobs",
      "worker_fallback_attempts",
      "worker_fallback_policy",
    ]) {
      const sel = h.selectCalls.find((s) => s.table === govTable);
      assert.ok(sel, `Expected select call on ${govTable}`);
      assert.notEqual(sel.cols.trim(), "*", `select("*") is forbidden on ${govTable}`);
    }

    // worker_jobs filtered strictly by job_type = 'ai_text'
    assert.ok(
      h.eqCalls.some(
        (e) => e.table === "worker_jobs" && e.col === "job_type" && e.val === "ai_text"
      )
    );

    // Lease, jobs, attempts, policy mapped accurately
    assert.equal(snap.governance.heavyComputeLease.status, "free");
    assert.equal(snap.governance.heavyComputeLease.fencingToken, 4);
    assert.equal(snap.governance.aiTextJobs.length, 1);
    assert.equal(snap.governance.aiTextJobs[0].agentId, "rohan");
    assert.equal(snap.governance.fallbackAttempts.length, 1);
    assert.equal(snap.governance.fallbackAttempts[0].providerTerminationState, "confirmed_stopped");
    assert.equal(snap.governance.fallbackPolicy.nominalHttpBudgetSeconds, 45);
    assert.equal(snap.governance.fallbackPolicy.maxAttemptsPerJob, 2);

    // Studio adapter read-only governance view
    const govView = h.adapter.mapSnapshotToGovernanceView(snap);
    assert.equal(govView.workerPresence.hasOnlineWorker, true);
    assert.equal(govView.heavyComputeLease.isQuarantined, false);
    assert.equal(govView.aiTextJobs[0].canTriggerManualFallback, true);
    assert.equal(govView.aiTextJobs[0].remainingFallbackAttempts, 2);
  }
);

await runTest(
  "6-7. AI Text jobs filter out non-ai_text rows and invalid/missing payload_json.agent_id",
  async () => {
    const fx = makeBaseDbFixtures();
    fx.worker_jobs = [
      ...fx.worker_jobs,
      {
        ...fx.worker_jobs[0],
        id: "30000000-0000-4000-8000-000000000002",
        job_type: "render",
        payload_json: { agent_id: "ekko" },
      },
      {
        ...fx.worker_jobs[0],
        id: "30000000-0000-4000-8000-000000000003",
        job_type: "ai_text",
        payload_json: { agent_id: "marika" }, // invalid for ai_text
      },
      {
        ...fx.worker_jobs[0],
        id: "30000000-0000-4000-8000-000000000004",
        job_type: "ai_text",
        payload_json: null, // corrupt payload
      },
    ];
    const h = makeHarness({ fixtures: fx });
    const snap = await h.repo.fetchStudioSnapshot();
    assert.equal(snap.governance.aiTextJobs.length, 1);
    assert.equal(snap.governance.aiTextJobs[0].id, JOB_ID);
  }
);

await runTest(
  "10. Zero leakage: forbidden & secret fields NEVER appear in serialized snapshot or fingerprint",
  async () => {
    const h = makeHarness();
    const snap = await h.repo.fetchStudioSnapshot();
    const serialized = JSON.stringify(snap);

    for (const forbidden of [
      "DO_NOT_LEAK_PROMPT_TEXT",
      "DO_NOT_LEAK_SNAPSHOT",
      "DO_NOT_LEAK_RESULT",
      "DO_NOT_LEAK_LOGS",
      "DO_NOT_LEAK_IDEM_KEY",
      "DO_NOT_LEAK_SESSION_REF",
      "DO_NOT_LEAK_APPROVAL_REASON",
      "DO_NOT_LEAK_FALLBACK_RESULT",
      "idempotency_key",
      "idempotencyKey",
      "ceo_session_ref",
      "ceoSessionRef",
      "config_snapshot_json",
      "finalized_fencing_token",
    ]) {
      assert.ok(
        !serialized.includes(forbidden),
        `Serialized snapshot must NOT contain forbidden marker/key: ${forbidden}`
      );
    }
  }
);

await runTest(
  "11. Fail-closed: failure on ANY governance source throws error (NEVER returns empty/partial governance)",
  async () => {
    const governanceSources = [
      "worker_get_presence_status",
      "worker_resource_leases",
      "worker_jobs",
      "worker_fallback_attempts",
      "worker_fallback_policy",
    ];
    for (const source of governanceSources) {
      const h = makeHarness({
        errors: { [source]: { code: "42P01", message: "relation does not exist" } },
      });
      await assert.rejects(
        () => h.repo.fetchStudioSnapshot(),
        /failed/i,
        `Query failure on ${source} MUST fail closed`
      );
    }

    // Missing heavy_compute row or manual_3tier policy row -> fail closed
    const fxNoLease = makeBaseDbFixtures();
    fxNoLease.worker_resource_leases = null;
    await assert.rejects(
      () => makeHarness({ fixtures: fxNoLease }).repo.fetchStudioSnapshot(),
      /heavy_compute/i
    );

    const fxNoPolicy = makeBaseDbFixtures();
    fxNoPolicy.worker_fallback_policy = null;
    await assert.rejects(
      () => makeHarness({ fixtures: fxNoPolicy }).repo.fetchStudioSnapshot(),
      /policy/i
    );
  }
);

await runTest(
  "4, 12, 13. Fingerprint determinism & sensitivity: identical snapshot keeps same fingerprint; EVERY governance change (including is_online flip at 90s with same last_seen_at) changes fingerprint",
  async () => {
    const snap1 = await makeHarness().repo.fetchStudioSnapshot();
    const snap1Again = await makeHarness().repo.fetchStudioSnapshot();
    assert.equal(snap1.fingerprint, snap1Again.fingerprint, "Identical snapshots must produce identical fingerprint");

    // A. is_online flips true -> false while last_seen_at is UNCHANGED (90s threshold passed!)
    const fxOffline = makeBaseDbFixtures();
    fxOffline.worker_presence_rpc.workers[0].is_online = false;
    fxOffline.worker_presence_rpc.workers[0].effective_status = "offline";
    const snapOffline = await makeHarness({ fixtures: fxOffline }).repo.fetchStudioSnapshot();
    assert.notEqual(snapOffline.fingerprint, snap1.fingerprint);

    // B. Quarantine status & epoch change
    const fxQuar = makeBaseDbFixtures();
    fxQuar.worker_resource_leases.status = "quarantined";
    fxQuar.worker_resource_leases.quarantine_id = QUARANTINE_ID;
    fxQuar.worker_resource_leases.quarantine_epoch = 1;
    const snapQuar = await makeHarness({ fixtures: fxQuar }).repo.fetchStudioSnapshot();
    assert.notEqual(snapQuar.fingerprint, snap1.fingerprint);

    // Verify adapter still allows manual fallback while quarantined (Owner decision!)
    const quarView = makeHarness().adapter.mapSnapshotToGovernanceView(snapQuar);
    assert.equal(quarView.heavyComputeLease.isQuarantined, true);
    assert.equal(quarView.aiTextJobs[0].canTriggerManualFallback, true);

    // C. Fallback attempt enters draining with drain_until
    const fxDrain = makeBaseDbFixtures();
    fxDrain.worker_fallback_attempts[0].status = "draining";
    fxDrain.worker_fallback_attempts[0].provider_termination_state = "unconfirmed";
    fxDrain.worker_fallback_attempts[0].drain_until = "2026-12-12T10:08:00.000Z";
    const snapDrain = await makeHarness({ fixtures: fxDrain }).repo.fetchStudioSnapshot();
    assert.notEqual(snapDrain.fingerprint, snap1.fingerprint);

    const drainView = makeHarness().adapter.mapSnapshotToGovernanceView(snapDrain);
    assert.equal(drainView.aiTextJobs[0].canTriggerManualFallback, false);
    assert.match(drainView.aiTextJobs[0].fallbackIneligibleReason, /draining/i);

    // D. Policy change
    const fxPol = makeBaseDbFixtures();
    fxPol.worker_fallback_policy.grace_period_seconds = 45;
    const snapPol = await makeHarness({ fixtures: fxPol }).repo.fetchStudioSnapshot();
    assert.notEqual(snapPol.fingerprint, snap1.fingerprint);
  }
);

await runTest(
  "14-15. SSE protocol compatibility & transient error recovery: emits snapshot + update ONLY on governance fingerprint change, preserves protocol on reconnect/resync",
  async () => {
    const fx1 = makeBaseDbFixtures();
    const fx2 = makeBaseDbFixtures();
    fx2.worker_presence_rpc.workers[0].is_online = false;
    fx2.worker_presence_rpc.workers[0].effective_status = "offline";

    const snap1 = await makeHarness({ fixtures: fx1 }).repo.fetchStudioSnapshot();
    const snap2 = await makeHarness({ fixtures: fx2 }).repo.fetchStudioSnapshot();

    const { sse } = makeHarness();
    const controller = new AbortController();
    let pollStep = 0;
    const transientErrors = [];

    const stream = sse.createStudioSseStream({
      initialSnapshot: snap1,
      fetchSnapshot: async () => {
        pollStep += 1;
        if (pollStep === 1) return snap1; // unchanged -> must NOT emit update
        if (pollStep === 2) throw new Error("transient governance query failure"); // must NOT emit fake partial snapshot
        return snap2; // changed -> MUST emit update with governance
      },
      signal: controller.signal,
      pollIntervalMs: 15,
      heartbeatIntervalMs: 5000,
      onTransientError: (msg) => transientErrors.push(msg),
    });

    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let collected = "";

    while (!collected.includes("event: update")) {
      const { value, done } = await reader.read();
      if (done) break;
      collected += decoder.decode(value, { stream: true });
    }
    controller.abort();
    await reader.cancel().catch(() => {});

    assert.ok(collected.includes("retry: 3000"));
    assert.ok(collected.includes("event: snapshot"));
    assert.ok(collected.includes("event: update"));
    assert.equal(transientErrors.length, 1);

    const updateMatches = collected.match(/event: update/g) ?? [];
    assert.equal(updateMatches.length, 1, "Must emit update ONLY once when fingerprint changed");
  }
);

const failed = results.filter((r) => !r.ok);
console.log(
  `\nSummary: ${results.length - failed.length} passed, ${failed.length} failed (total ${results.length})`
);
if (failed.length > 0) process.exit(1);
