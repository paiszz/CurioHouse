/**
 * Milestone 3.5D Stage 2D — Step 2 Offline Regression Tests
 * Targets:
 * - `web/src/lib/studio-governance-actions.ts`
 * - `web/src/components/ClearQuarantineModal.tsx`
 * - `web/src/components/GovernanceOverviewCard.tsx`
 * - `web/src/components/InspectionPanel.tsx`
 * - `web/src/components/CurioHouseStudio.tsx`
 *
 * Run from `web/`:
 *   node tests/stage2d-step2-ceo-governance-actions.test.mjs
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

const CHANNEL_ID = "10000000-0000-4000-8000-000000000001";
const EPISODE_ID = "20000000-0000-4000-8000-000000000001";
const JOB_ID = "30000000-0000-4000-8000-000000000001";
const QUARANTINE_ID = "50000000-0000-4000-8000-000000000001";

const actions = loadTsxModule(
  path.join(SRC_ROOT, "lib", "studio-governance-actions.ts")
);
const adapter = loadTsxModule(path.join(SRC_ROOT, "lib", "studio-adapter.ts"));

const baseOverrides = {
  "next/navigation": { useRouter: () => ({ replace: () => {} }) },
  "@/components/LogoutButton": {
    LogoutButton: () => React.createElement("button", { type: "button" }, "Lock"),
  },
  "@/components/PixelSprites": {
    PixelCharacterSprite: () => React.createElement("span", null, "sprite"),
  },
  "@/components/IsometricOfficeCanvas": {
    IsometricOfficeCanvas: () => React.createElement("div", null, "canvas"),
  },
  "@/components/BottomHud": {
    BottomHud: () => React.createElement("div", null, "bottom-hud"),
  },
};

const { ClearQuarantineModal } = loadTsxModule(
  path.join(SRC_ROOT, "components", "ClearQuarantineModal.tsx"),
  baseOverrides
);
const { GovernanceOverviewCard } = loadTsxModule(
  path.join(SRC_ROOT, "components", "GovernanceOverviewCard.tsx"),
  baseOverrides
);
const { InspectionPanel } = loadTsxModule(
  path.join(SRC_ROOT, "components", "InspectionPanel.tsx"),
  baseOverrides
);

function makeSnapshot(leaseStatus = "quarantined") {
  const emp = (id, name, desk) => ({
    id,
    deskNumber: desk,
    name,
    role: name,
    accentColor: "#4E7EA8",
    state: "idle",
    bubbleText: "Standby.",
    currentEpisodeId: EPISODE_ID,
    updatedAt: "2026-12-13T10:00:00.000Z",
  });
  return {
    ok: true,
    mode: "live",
    updatedAt: "2026-12-13T10:00:00.000Z",
    fingerprint: `fp-${leaseStatus}`,
    channels: [
      {
        id: CHANNEL_ID,
        slug: "distriklol",
        name: "Distriklol",
        styleType: "hybrid_25d",
        voiceId: "id-ID-ArdiNeural",
        totalFinishedVideos: 2,
        episodeCode: "EP-003",
        episodeTitle: "Kiko vs AC",
        progressPercent: 20,
        waitingApproval: false,
        approvalCheckpoint: null,
        metrics: { hookScore: 0, sceneCount: 0, durationSec: 0, hypeScore: 0 },
        latestEpisode: {
          id: EPISODE_ID,
          episodeNumber: 3,
          title: "Kiko vs AC",
          status: "draft",
          hooksJson: [],
          selectedScript: null,
          storyboardJson: [],
          captionsJson: [],
          audioUrl: null,
          videoUrl: null,
          hookScore: 0,
          hypeScore: 0,
          updatedAt: "2026-12-13T10:00:00.000Z",
        },
        recentIdeas: [],
      },
    ],
    employees: {
      boss: emp("boss", "Bos (CEO)", "BOS"),
      nolan: emp("nolan", "Nolan", "01"),
      tifa: emp("tifa", "Tifa", "02"),
      rohan: emp("rohan", "Rohan", "03"),
      marika: emp("marika", "Marika", "04"),
      ekko: emp("ekko", "Ekko", "05"),
      evelyn: emp("evelyn", "Evelyn", "06"),
    },
    governance: {
      workerPresence: {
        offlineThresholdSeconds: 90,
        workers: [
          {
            workerId: "worker-laptop-01",
            reportedStatus: "online",
            effectiveStatus: "online",
            isOnline: true,
            quarantined: leaseStatus === "quarantined",
            lastSeenAt: "2026-12-13T09:59:50.000Z",
          },
        ],
      },
      heavyComputeLease: {
        resourceKey: "heavy_compute",
        status: leaseStatus,
        fencingToken: 4,
        holderWorkerId: null,
        holderJobId: null,
        leaseExpiresAt: null,
        quarantineId: leaseStatus === "quarantined" ? QUARANTINE_ID : null,
        quarantineEpoch: leaseStatus === "quarantined" ? 3 : 3,
        quarantineReason:
          leaseStatus === "quarantined"
            ? "WAIT_ABANDONED on mutex acquire"
            : null,
        quarantinedAt:
          leaseStatus === "quarantined" ? "2026-12-13T09:55:00.000Z" : null,
        updatedAt: "2026-12-13T09:55:00.000Z",
      },
      aiTextJobs: [],
      fallbackAttempts: [],
      fallbackPolicy: {
        perProviderTimeoutSeconds: 15,
        providerCount: 3,
        nominalHttpBudgetSeconds: 45,
        defaultLeaseTtlSeconds: 120,
        gracePeriodSeconds: 30,
        maxAttemptsPerJob: 2,
        updatedAt: "2026-12-13T09:00:00.000Z",
      },
    },
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test("1. enqueueAiTextJob succeeds on valid 201 server response and sends zero forbidden fields", async () => {
  let capturedUrl = null;
  let capturedBody = null;
  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 201,
      json: async () => ({
        ok: true,
        job_id: JOB_ID,
        status: "queued",
        agent_id: "nolan",
        channel_slug: "distriklol",
        model: "DEFAULT",
      }),
    };
  };

  const res = await actions.enqueueAiTextJob(
    {
      episodeId: EPISODE_ID,
      agentId: "nolan",
      channelSlug: "distriklol",
      topic: "Kipas angin legend",
    },
    mockFetch
  );

  assert.equal(capturedUrl, "/api/worker/ai-text/enqueue");
  assert.deepEqual(Object.keys(capturedBody).sort(), [
    "agent_id",
    "channel_slug",
    "episode_id",
    "topic",
  ]);
  for (const forbidden of ["prompt", "model", "config_snapshot", "fencing_token"]) {
    assert.equal(forbidden in capturedBody, false);
  }
  assert.equal(res.ok, true);
  assert.equal(res.jobId, JOB_ID);
  assert.equal(res.status, "queued");
  assert.equal(res.model, "DEFAULT");
});

await test("2. enqueueAiTextJob rejects conflict (409), unauthorized (401), incomplete server response, and network failure", async () => {
  const r409 = await actions.enqueueAiTextJob(
    { episodeId: EPISODE_ID, agentId: "rohan", channelSlug: "distriklol" },
    async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        ok: false,
        code: "CONFLICT_INVALID_AI_TEXT_STATUS",
        error: "Status episode tidak cocok untuk Rohan.",
      }),
    })
  );
  assert.equal(r409.ok, false);
  assert.equal(r409.conflict, true);
  assert.equal(r409.code, "CONFLICT_INVALID_AI_TEXT_STATUS");

  const r401 = await actions.enqueueAiTextJob(
    { episodeId: EPISODE_ID, agentId: "nolan", channelSlug: "distriklol" },
    async () => ({
      ok: false,
      status: 401,
      json: async () => ({ ok: false, code: "UNAUTHORIZED" }),
    })
  );
  assert.equal(r401.ok, false);
  assert.equal(r401.unauthorized, true);

  // Incomplete 200 response (missing job_id/status) MUST fail closed
  const rIncomplete = await actions.enqueueAiTextJob(
    { episodeId: EPISODE_ID, agentId: "nolan", channelSlug: "distriklol" },
    async () => ({
      ok: true,
      status: 201,
      json: async () => ({ ok: true }),
    })
  );
  assert.equal(rIncomplete.ok, false);
  assert.equal(rIncomplete.code, "INVALID_SERVER_RESPONSE");

  const rNet = await actions.enqueueAiTextJob(
    { episodeId: EPISODE_ID, agentId: "nolan", channelSlug: "distriklol" },
    async () => {
      throw new Error("ECONNRESET");
    }
  );
  assert.equal(rNet.ok, false);
  assert.equal(rNet.code, "NETWORK_ERROR");
});

await test("3. clearHeavyComputeQuarantine succeeds with CEO confirmation and never sends ceo_session_ref", async () => {
  let capturedUrl = null;
  let capturedBody = null;
  const res = await actions.clearHeavyComputeQuarantine(
    {
      expectedQuarantineId: QUARANTINE_ID,
      expectedEpoch: 3,
      reason: "Proses lama sudah berhenti total.",
      confirmedProcessesStopped: true,
    },
    async (url, init) => {
      capturedUrl = url;
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          resource_status: "free",
          quarantine_epoch: 3,
        }),
      };
    }
  );

  assert.equal(capturedUrl, "/api/studio/quarantine/clear");
  assert.deepEqual(Object.keys(capturedBody).sort(), [
    "confirmed_processes_stopped",
    "expected_epoch",
    "expected_quarantine_id",
    "reason",
  ]);
  assert.equal("ceo_session_ref" in capturedBody, false);
  assert.equal(res.ok, true);
  assert.equal(res.resourceStatus, "free");
});

await test("4. clearHeavyComputeQuarantine blocks unconfirmed submission and surfaces server 409 rejection", async () => {
  let called = false;
  const rUnconfirmed = await actions.clearHeavyComputeQuarantine(
    {
      expectedQuarantineId: QUARANTINE_ID,
      expectedEpoch: 3,
      reason: "Coba bypass",
      confirmedProcessesStopped: false,
    },
    async () => {
      called = true;
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
  );
  assert.equal(called, false);
  assert.equal(rUnconfirmed.ok, false);
  assert.equal(rUnconfirmed.code, "CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED");

  const rRunning = await actions.clearHeavyComputeQuarantine(
    {
      expectedQuarantineId: QUARANTINE_ID,
      expectedEpoch: 3,
      reason: "Sudah dicek",
      confirmedProcessesStopped: true,
    },
    async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        ok: false,
        code: "CONFLICT_HEAVY_JOB_STILL_RUNNING",
        error: "Masih ada heavy job aktif berjalan.",
      }),
    })
  );
  assert.equal(rRunning.ok, false);
  assert.equal(rRunning.conflict, true);
  assert.match(rRunning.error, /heavy job aktif/);
});

await test("5. Double submission prevention & loading/success/error UI states in Bos tab and modal", async () => {
  const snap = makeSnapshot("quarantined");
  const governance = adapter.mapSnapshotToGovernanceView(snap);

  const loadingHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance,
      ceoActions: {
        activeEpisodeId: EPISODE_ID,
        activeEpisodeCode: "EP-003",
        isEnqueueing: true,
        enqueueFeedback: { tone: "success", message: "Job diantrekan." },
        onEnqueueAiText: () => {},
        isClearingQuarantine: true,
        clearQuarantineFeedback: {
          tone: "error",
          message: "Masih ada heavy job aktif.",
        },
        onOpenClearQuarantine: () => {},
      },
    })
  );
  assert.match(loadingHtml, /Mengantrekan ke Worker\.\.\./);
  assert.match(loadingHtml, /data-testid="ceo-enqueue-ai-text-btn"[^>]*disabled/);
  assert.match(loadingHtml, /Membersihkan Quarantine\.\.\./);
  assert.match(loadingHtml, /data-testid="ceo-open-clear-quarantine-btn"[^>]*disabled/);
  assert.match(loadingHtml, /Job diantrekan\./);
  assert.match(loadingHtml, /Masih ada heavy job aktif\./);

  const modalHtml = renderToStaticMarkup(
    React.createElement(ClearQuarantineModal, {
      lease: governance.heavyComputeLease,
      isSubmitting: true,
      errorMessage: "Epoch quarantine sudah berubah.",
      onConfirm: () => {},
      onClose: () => {},
    })
  );
  assert.match(modalHtml, /data-testid="clear-quarantine-modal"/);
  assert.match(modalHtml, /Membersihkan\.\.\./);
  assert.match(modalHtml, /data-testid="clear-quarantine-submit-btn"[^>]*disabled/);
  assert.match(modalHtml, /Epoch quarantine sudah berubah\./);
});

await test("6. Agent tabs (Nolan, Tifa, Rohan, Marika, Ekko, Evelyn) have ZERO CEO governance mutation controls", async () => {
  const snap = makeSnapshot("quarantined");
  const governance = adapter.mapSnapshotToGovernanceView(snap);
  const channel = adapter.mapSnapshotToLiveChannels(snap).distriklol;
  const ceoGovernanceActions = {
    activeEpisodeId: EPISODE_ID,
    activeEpisodeCode: "EP-003",
    isEnqueueing: false,
    enqueueFeedback: null,
    onEnqueueAiText: () => {},
    isClearingQuarantine: false,
    clearQuarantineFeedback: null,
    onOpenClearQuarantine: () => {},
  };

  // Boss tab DOES show CEO controls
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
  assert.match(bossHtml, /data-testid="ceo-enqueue-ai-text-card"/);
  assert.match(bossHtml, /data-testid="ceo-open-clear-quarantine-btn"/);

  // Every non-boss agent tab MUST NOT contain enqueue or clear quarantine controls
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
    assert.doesNotMatch(html, /ceo-enqueue-ai-text-card/);
    assert.doesNotMatch(html, /ceo-enqueue-ai-text-btn/);
    assert.doesNotMatch(html, /ceo-open-clear-quarantine-btn/);
    assert.doesNotMatch(html, /Clear Quarantine/);
  }
});

await test("7. Governance snapshot/SSE refresh clears quarantine button when lease becomes free", async () => {
  const snapQuarantined = makeSnapshot("quarantined");
  const snapFree = makeSnapshot("free");
  const ceoActions = {
    activeEpisodeId: EPISODE_ID,
    activeEpisodeCode: "EP-003",
    isEnqueueing: false,
    enqueueFeedback: null,
    onEnqueueAiText: () => {},
    isClearingQuarantine: false,
    clearQuarantineFeedback: null,
    onOpenClearQuarantine: () => {},
  };

  const beforeHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance: adapter.mapSnapshotToGovernanceView(snapQuarantined),
      ceoActions,
    })
  );
  assert.match(beforeHtml, /data-testid="ceo-open-clear-quarantine-btn"/);

  const afterHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance: adapter.mapSnapshotToGovernanceView(snapFree),
      ceoActions,
    })
  );
  assert.doesNotMatch(afterHtml, /data-testid="ceo-open-clear-quarantine-btn"/);
  assert.match(afterHtml, />Free</);
});

await test("8. Static security boundary: zero direct Supabase mutations, isolated fallback boundaries, zero sensitive leaks", async () => {
  const filesToCheck = [
    "lib/studio-governance-actions.ts",
    "components/ClearQuarantineModal.tsx",
    "components/GovernanceOverviewCard.tsx",
    "components/AgentAiTextJobCard.tsx",
    "components/CurioHouseStudio.tsx",
  ];

  const noManualFallbackFiles = new Set([
    "components/ClearQuarantineModal.tsx",
    "components/AgentAiTextJobCard.tsx",
  ]);

  for (const rel of filesToCheck) {
    const src = fs.readFileSync(path.join(SRC_ROOT, rel), "utf8");
    assert.doesNotMatch(src, /createSupabaseAdminClient|createClient\(/);
    assert.doesNotMatch(src, /SUPABASE_SECRET_KEY|WORKER_API_TOKEN/);
    if (noManualFallbackFiles.has(rel)) {
      assert.doesNotMatch(
        src,
        /\/api\/studio\/ai-text\/manual-fallback|triggerManualFallback|recoverStaleFallbackAttempts/
      );
    }
  }

  // Confirm CurioHouseStudio uses ref guards + refreshNow() after mutations (no new setInterval polling)
  const studioSrc = fs.readFileSync(
    path.join(SRC_ROOT, "components", "CurioHouseStudio.tsx"),
    "utf8"
  );
  assert.match(studioSrc, /isEnqueueingRef\.current/);
  assert.match(studioSrc, /isClearingQuarantineRef\.current/);
  assert.match(studioSrc, /void refreshNow\(\)/);
  assert.doesNotMatch(studioSrc, /setInterval\(/);
});

console.log(`\nALL ${passed}/8 STAGE 2D STEP 2 CEO GOVERNANCE ACTION TESTS PASSED`);
