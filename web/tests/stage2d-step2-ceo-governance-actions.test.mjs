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
const {
  GovernanceOverviewCard,
  filterEligibleTifaIdeas,
  resolveEffectiveTifaIdeaId,
  formatTifaIdeaOptionLabel,
} = loadTsxModule(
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

await test("9. Client action enqueueAiTextJob: Tifa requires ideaId & sends idea_id; Nolan/Rohan/Evelyn never send idea_id", async () => {
  const IDEA_UUID = "60000000-0000-4000-8000-000000000001";
  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 201,
      json: async () => ({
        ok: true,
        job_id: JOB_ID,
        status: "queued",
        model: "DEFAULT",
      }),
    };
  };

  // Tifa with valid ideaId sends idea_id
  const tifaOk = await actions.enqueueAiTextJob(
    {
      episodeId: EPISODE_ID,
      agentId: "tifa",
      channelSlug: "distriklol",
      ideaId: `  ${IDEA_UUID}  `,
    },
    okFetch
  );
  assert.equal(tifaOk.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.agent_id, "tifa");
  assert.equal(calls[0].body.idea_id, IDEA_UUID);

  // Tifa without ideaId (missing or blank) is rejected before calling fetch
  const fetchCountBefore = calls.length;
  const tifaMissing = await actions.enqueueAiTextJob(
    {
      episodeId: EPISODE_ID,
      agentId: "tifa",
      channelSlug: "distriklol",
    },
    okFetch
  );
  assert.equal(tifaMissing.ok, false);
  assert.equal(tifaMissing.status, 400);
  assert.equal(tifaMissing.code, "BAD_REQUEST");

  const tifaBlank = await actions.enqueueAiTextJob(
    {
      episodeId: EPISODE_ID,
      agentId: "tifa",
      channelSlug: "distriklol",
      ideaId: "   ",
    },
    okFetch
  );
  assert.equal(tifaBlank.ok, false);
  assert.equal(tifaBlank.status, 400);
  assert.equal(calls.length, fetchCountBefore);

  // Nolan, Rohan, Evelyn NEVER send idea_id even if passed
  for (const otherAgent of ["nolan", "rohan", "evelyn"]) {
    const res = await actions.enqueueAiTextJob(
      {
        episodeId: EPISODE_ID,
        agentId: otherAgent,
        channelSlug: "distriklol",
        ideaId: IDEA_UUID,
      },
      okFetch
    );
    assert.equal(res.ok, true);
    const lastBody = calls[calls.length - 1].body;
    assert.equal(lastBody.agent_id, otherAgent);
    assert.equal(
      Object.prototype.hasOwnProperty.call(lastBody, "idea_id"),
      false,
      `${otherAgent} must never send idea_id`
    );
  }
});

await test("10. Adapter & Tifa idea helpers preserve id/status, filter new|selected only, and prevent stale cross-channel/ineligible selection", async () => {
  const IDEA_NEW = "61000000-0000-4000-8000-000000000001";
  const IDEA_SELECTED = "61000000-0000-4000-8000-000000000002";
  const IDEA_USED = "61000000-0000-4000-8000-000000000003";
  const IDEA_REJECTED = "61000000-0000-4000-8000-000000000004";
  const OTHER_CHANNEL_IDEA = "62000000-0000-4000-8000-000000000001";

  const snap = makeSnapshot("free");
  snap.channels[0].recentIdeas = [
    {
      id: IDEA_NEW,
      title: "Satpam Nanya Alasan Hidup",
      summary: "Premis absurd di gerbang komplek.",
      sourceUrl: null,
      status: "new",
      createdAt: "2026-12-15T13:05:41.000Z",
    },
    {
      id: IDEA_SELECTED,
      title: "Kiko vs AC Rusak",
      summary: "Revisi naskah komedi.",
      sourceUrl: null,
      status: "selected",
      createdAt: "2026-12-14T10:00:00.000Z",
    },
    {
      id: IDEA_USED,
      title: "Ide Sudah Dipakai",
      summary: "Tidak boleh muncul.",
      sourceUrl: null,
      status: "used",
      createdAt: "2026-12-13T10:00:00.000Z",
    },
    {
      id: IDEA_REJECTED,
      title: "Ide Ditolak",
      summary: "Tidak boleh muncul.",
      sourceUrl: null,
      status: "rejected",
      createdAt: "2026-12-12T10:00:00.000Z",
    },
  ];

  const liveChannel = adapter.mapSnapshotToLiveChannels(snap).distriklol;
  assert.equal(liveChannel.recentIdeas.length, 4);
  assert.equal(liveChannel.recentIdeas[0].id, IDEA_NEW);
  assert.equal(liveChannel.recentIdeas[0].status, "new");
  assert.equal(liveChannel.recentIdeas[2].status, "used");

  const eligible = filterEligibleTifaIdeas(liveChannel.recentIdeas);
  assert.deepEqual(
    eligible.map((i) => i.id),
    [IDEA_NEW, IDEA_SELECTED]
  );
  assert.equal(
    formatTifaIdeaOptionLabel(eligible[0]),
    "[BARU] Satpam Nanya Alasan Hidup"
  );
  assert.equal(
    formatTifaIdeaOptionLabel(eligible[1]),
    "[DIPILIH] Kiko vs AC Rusak"
  );

  // Valid selection preserved
  assert.equal(resolveEffectiveTifaIdeaId(IDEA_SELECTED, eligible), IDEA_SELECTED);
  // Stale selection from another channel falls back to first eligible idea
  assert.equal(resolveEffectiveTifaIdeaId(OTHER_CHANNEL_IDEA, eligible), IDEA_NEW);
  // Stale selection that became ineligible (`used`) falls back to first eligible idea
  assert.equal(resolveEffectiveTifaIdeaId(IDEA_USED, eligible), IDEA_NEW);
  // Empty eligible list returns empty string
  assert.equal(resolveEffectiveTifaIdeaId(IDEA_NEW, []), "");
});

await test("11. GovernanceOverviewCard Tifa selector UI: Tifa-only, status labels, summary, empty state disabled, read-only hidden, Desktop/Mobile wiring consistent", async () => {
  const IDEA_NEW = "61000000-0000-4000-8000-000000000001";
  const IDEA_SELECTED = "61000000-0000-4000-8000-000000000002";
  const IDEA_USED = "61000000-0000-4000-8000-000000000003";
  const IDEA_REJECTED = "61000000-0000-4000-8000-000000000004";

  const snap = makeSnapshot("free");
  const governance = adapter.mapSnapshotToGovernanceView(snap);
  const mixedIdeas = [
    {
      id: IDEA_NEW,
      title: "Satpam Nanya Alasan Hidup",
      summary: "Kiko ditanya alasan hidup di portal komplek.",
      sourceUrl: null,
      status: "new",
      createdAt: "2026-12-15T13:05:41.000Z",
    },
    {
      id: IDEA_SELECTED,
      title: "Kiko vs AC Rusak",
      summary: "Ringkasan ide terpilih.",
      sourceUrl: null,
      status: "selected",
      createdAt: "2026-12-14T10:00:00.000Z",
    },
    {
      id: IDEA_USED,
      title: "Ide Used Rahasia",
      summary: "Tidak boleh tampil.",
      sourceUrl: null,
      status: "used",
      createdAt: "2026-12-13T10:00:00.000Z",
    },
    {
      id: IDEA_REJECTED,
      title: "Ide Rejected Rahasia",
      summary: "Tidak boleh tampil.",
      sourceUrl: null,
      status: "rejected",
      createdAt: "2026-12-12T10:00:00.000Z",
    },
  ];

  const baseCeoActions = {
    activeEpisodeId: EPISODE_ID,
    activeEpisodeCode: "EP #9002",
    availableIdeas: mixedIdeas,
    isEnqueueing: false,
    enqueueFeedback: null,
    onEnqueueAiText: () => {},
    isClearingQuarantine: false,
    clearQuarantineFeedback: null,
    onOpenClearQuarantine: () => {},
  };

  // Non-Tifa agents do NOT show Tifa selector
  for (const agent of ["nolan", "rohan", "evelyn"]) {
    const html = renderToStaticMarkup(
      React.createElement(GovernanceOverviewCard, {
        governance,
        ceoActions: baseCeoActions,
        defaultAiAgent: agent,
      })
    );
    assert.doesNotMatch(html, /ceo-enqueue-tifa-idea-select/);
    assert.doesNotMatch(html, /ceo-enqueue-tifa-idea-empty/);
  }

  // Tifa with eligible ideas shows selector, [BARU]/[DIPILIH] labels, summary, episode context, and excludes used/rejected
  const tifaHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance,
      ceoActions: baseCeoActions,
      defaultAiAgent: "tifa",
    })
  );
  assert.match(tifaHtml, /data-testid="ceo-enqueue-tifa-idea-select"/);
  assert.match(tifaHtml, /\[BARU\] Satpam Nanya Alasan Hidup/);
  assert.match(tifaHtml, /\[DIPILIH\] Kiko vs AC Rusak/);
  assert.doesNotMatch(tifaHtml, /Ide Used Rahasia/);
  assert.doesNotMatch(tifaHtml, /Ide Rejected Rahasia/);
  assert.match(tifaHtml, /data-testid="ceo-enqueue-tifa-idea-summary"/);
  assert.match(tifaHtml, /Kiko ditanya alasan hidup di portal komplek\./);
  assert.match(tifaHtml, /EP #9002/);
  assert.doesNotMatch(
    tifaHtml,
    /data-testid="ceo-enqueue-ai-text-btn"[^>]*\sdisabled=""/
  );

  // Tifa with only ineligible (used/rejected) ideas shows empty state & disables submit button
  const emptyTifaHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance,
      ceoActions: {
        ...baseCeoActions,
        availableIdeas: mixedIdeas.filter(
          (i) => i.status === "used" || i.status === "rejected"
        ),
      },
      defaultAiAgent: "tifa",
    })
  );
  assert.doesNotMatch(emptyTifaHtml, /data-testid="ceo-enqueue-tifa-idea-select"/);
  assert.match(emptyTifaHtml, /data-testid="ceo-enqueue-tifa-idea-empty"/);
  assert.match(
    emptyTifaHtml,
    /Belum ada ide eligible \(status baru\/dipilih\) untuk channel ini\. Jalankan Nolan terlebih dahulu\./
  );
  assert.match(
    emptyTifaHtml,
    /data-testid="ceo-enqueue-ai-text-btn"[^>]*\sdisabled=""/
  );

  // Read-only mode (no ceoActions) never renders Tifa selector
  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance,
      defaultAiAgent: "tifa",
    })
  );
  assert.doesNotMatch(readOnlyHtml, /ceo-enqueue-tifa-idea-select/);
  assert.doesNotMatch(readOnlyHtml, /ceo-enqueue-tifa-idea-empty/);

  // Desktop & Mobile Sheet wiring consistency in CurioHouseStudio.tsx
  const studioSrc = fs.readFileSync(
    path.join(SRC_ROOT, "components", "CurioHouseStudio.tsx"),
    "utf8"
  );
  assert.match(studioSrc, /availableIdeas:\s*activeChannel\.recentIdeas/);
  assert.match(studioSrc, /ideaId:\s*payload\.ideaId/);
  const sharedWiringMatches = studioSrc.match(
    /ceoGovernanceActions=\{ceoGovernanceActions\}/g
  );
  assert.equal(
    sharedWiringMatches?.length,
    2,
    "Desktop and Mobile InspectionPanel must both receive the shared ceoGovernanceActions"
  );
});

await test("12. Stage 3H.1 + 3H.6.1 enqueueWorkerMediaJob: sends exact 3-field POST /api/worker/jobs contract for audio & render, blocks other jobTypes, handles 400/401/403/404/409/429/500/503/network with ZERO retry", async () => {
  const calls = [];
  const okFetch = async (url, init) => {
    const parsedBody = JSON.parse(init.body);
    calls.push({ url, method: init.method, body: parsedBody });
    return {
      ok: true,
      status: 201,
      json: async () => ({
        ok: true,
        message: `Job ${parsedBody.jobType} diantrekan.`,
        job: {
          id: JOB_ID,
          episodeId: EPISODE_ID,
          channelSlug: "distriklol",
          jobType: parsedBody.jobType,
          status: "queued",
          attempts: 0,
          maxAttempts: 1,
          createdAt: "2026-12-16T00:45:00.000Z",
        },
      }),
    };
  };

  // Valid audio enqueue
  const okAudio = await actions.enqueueWorkerMediaJob(
    {
      episodeId: EPISODE_ID,
      jobType: "audio",
      channelSlug: "distriklol",
    },
    okFetch
  );
  assert.equal(okAudio.ok, true);
  assert.equal(okAudio.jobId, JOB_ID);
  assert.equal(okAudio.jobType, "audio");
  assert.equal(okAudio.status, "queued");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/worker/jobs");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, {
    episodeId: EPISODE_ID,
    jobType: "audio",
    channelSlug: "distriklol",
  });

  // Valid Ekko render enqueue (exact 3-field payload, no maxAttempts/command/path)
  const okRender = await actions.enqueueWorkerMediaJob(
    {
      episodeId: EPISODE_ID,
      jobType: "render",
      channelSlug: "distriklol",
    },
    okFetch
  );
  assert.equal(okRender.ok, true);
  assert.equal(okRender.jobId, JOB_ID);
  assert.equal(okRender.jobType, "render");
  assert.equal(okRender.status, "queued");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, {
    episodeId: EPISODE_ID,
    jobType: "render",
    channelSlug: "distriklol",
  });
  assert.deepEqual(Object.keys(calls[1].body).sort(), [
    "channelSlug",
    "episodeId",
    "jobType",
  ]);

  // Non-media jobTypes (yt_dlp, ai_text, shell) are strictly blocked before calling fetch
  for (const blockedType of ["yt_dlp", "ai_text", "shell"]) {
    const blocked = await actions.enqueueWorkerMediaJob(
      {
        episodeId: EPISODE_ID,
        jobType: blockedType,
        channelSlug: "distriklol",
      },
      okFetch
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.code, "FORBIDDEN");
  }
  assert.equal(calls.length, 2);

  // Empty episodeId rejected before fetch
  const emptyEp = await actions.enqueueWorkerMediaJob(
    { episodeId: "  ", jobType: "render", channelSlug: "distriklol" },
    okFetch
  );
  assert.equal(emptyEp.ok, false);
  assert.equal(emptyEp.status, 400);
  assert.equal(calls.length, 2);

  // HTTP error statuses handled cleanly with ZERO retry (fetch called exactly once per call)
  for (const [status, expectedCode] of [
    [400, "BAD_REQUEST"],
    [401, "UNAUTHORIZED"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
    [429, "RATE_LIMITED"],
    [500, "REQUEST_FAILED"],
    [503, "SERVICE_UNAVAILABLE"],
  ]) {
    let fetchCount = 0;
    const errRes = await actions.enqueueWorkerMediaJob(
      { episodeId: EPISODE_ID, jobType: "render", channelSlug: "distriklol" },
      async () => {
        fetchCount += 1;
        return {
          ok: false,
          status,
          json: async () => ({ ok: false, error: `HTTP ${status}` }),
        };
      }
    );
    assert.equal(fetchCount, 1, `status ${status} must not auto-retry`);
    assert.equal(errRes.ok, false);
    assert.equal(errRes.status, status);
    assert.equal(errRes.code, expectedCode);
    assert.equal(errRes.unauthorized, status === 401);
    assert.equal(errRes.conflict, status === 409);
    assert.equal(errRes.rateLimited, status === 429);
  }

  // Malformed response
  const malformedRes = await actions.enqueueWorkerMediaJob(
    { episodeId: EPISODE_ID, jobType: "render", channelSlug: "distriklol" },
    async () => ({ ok: true, status: 201, json: async () => ({ ok: true, job: {} }) })
  );
  assert.equal(malformedRes.ok, false);
  assert.equal(malformedRes.code, "INVALID_SERVER_RESPONSE");

  // Network error (ZERO retry)
  let netFetchCount = 0;
  const netRes = await actions.enqueueWorkerMediaJob(
    { episodeId: EPISODE_ID, jobType: "render", channelSlug: "distriklol" },
    async () => {
      netFetchCount += 1;
      throw new Error("socket hang up");
    }
  );
  assert.equal(netFetchCount, 1);
  assert.equal(netRes.ok, false);
  assert.equal(netRes.code, "NETWORK_ERROR");
});

await test("13. Stage 3H.1 + 3H.6.1 UI: CEO Bos tab shows active Marika & Ekko controls with loading/feedback; read-only & agent tabs hide controls; Desktop/Mobile & double-click guard wired", async () => {
  const snap = makeSnapshot("free");
  const governance = adapter.mapSnapshotToGovernanceView(snap);
  const channel = adapter.mapSnapshotToLiveChannels(snap).distriklol;

  const ceoActions = {
    activeEpisodeId: EPISODE_ID,
    activeEpisodeCode: "EP #9002",
    isEnqueueing: false,
    enqueueFeedback: null,
    onEnqueueAiText: () => {},
    isEnqueueingAudio: false,
    enqueueAudioFeedback: null,
    onEnqueueMarikaAudio: () => {},
    isEnqueueingRender: false,
    enqueueRenderFeedback: null,
    onEnqueueEkkoRender: () => {},
    isClearingQuarantine: false,
    clearQuarantineFeedback: null,
    onOpenClearQuarantine: () => {},
  };

  // Bos tab shows both Marika audio & Ekko render buttons enabled when activeEpisodeId & handlers exist
  const readyHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, { governance, ceoActions })
  );
  assert.match(readyHtml, /data-testid="ceo-media-pipeline-card"/);
  assert.match(readyHtml, /Produksi Audio \(Marika\)/);
  assert.doesNotMatch(
    readyHtml,
    /data-testid="ceo-enqueue-marika-audio-btn"[^>]*\sdisabled=""/
  );
  assert.match(readyHtml, /Render Video \(Ekko\)/);
  assert.doesNotMatch(
    readyHtml,
    /data-testid="ceo-enqueue-ekko-render-btn"[^>]*\sdisabled=""/
  );

  // Loading & feedback states for both Marika and Ekko
  const loadingHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, {
      governance,
      ceoActions: {
        ...ceoActions,
        isEnqueueingAudio: true,
        enqueueAudioFeedback: {
          tone: "error",
          message: "Episode belum berstatus script_approved.",
        },
        isEnqueueingRender: true,
        enqueueRenderFeedback: {
          tone: "success",
          message: "Job render Ekko diantrekan (queued, ID: 12345678…).",
        },
      },
    })
  );
  assert.match(loadingHtml, /Mengantrekan Audio Marika\.\.\./);
  assert.match(
    loadingHtml,
    /data-testid="ceo-enqueue-marika-audio-btn"[^>]*\sdisabled=""/
  );
  assert.match(loadingHtml, /data-testid="ceo-enqueue-audio-feedback"/);
  assert.match(loadingHtml, /Episode belum berstatus script_approved\./);
  assert.match(loadingHtml, /Mengantrekan Render Ekko\.\.\./);
  assert.match(
    loadingHtml,
    /data-testid="ceo-enqueue-ekko-render-btn"[^>]*\sdisabled=""/
  );
  assert.match(loadingHtml, /data-testid="ceo-enqueue-render-feedback"/);
  assert.match(loadingHtml, /Job render Ekko diantrekan/);

  // Read-only GovernanceOverviewCard (no ceoActions) & all 6 non-boss agent tabs hide media controls
  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, { governance })
  );
  assert.doesNotMatch(readOnlyHtml, /ceo-media-pipeline-card/);
  assert.doesNotMatch(readOnlyHtml, /ceo-enqueue-marika-audio-btn/);
  assert.doesNotMatch(readOnlyHtml, /ceo-enqueue-ekko-render-btn/);

  for (const agentId of ["nolan", "tifa", "rohan", "marika", "ekko", "evelyn"]) {
    const agentHtml = renderToStaticMarkup(
      React.createElement(InspectionPanel, {
        channel,
        selectedAgentId: agentId,
        activeEpisodeId: EPISODE_ID,
        governance,
        ceoGovernanceActions: ceoActions,
        onSelectAgent: () => {},
        onApprove: () => {},
        onRequestRevision: () => {},
      })
    );
    assert.doesNotMatch(agentHtml, /ceo-media-pipeline-card/);
    assert.doesNotMatch(agentHtml, /ceo-enqueue-marika-audio-btn/);
    assert.doesNotMatch(agentHtml, /ceo-enqueue-ekko-render-btn/);
  }

  // Wiring verification: Ekko button has onClick wired to onEnqueueEkkoRender, and CurioHouseStudio guards double-click & shares ceoGovernanceActions across Desktop & Mobile
  const cardSrc = fs.readFileSync(
    path.join(SRC_ROOT, "components", "GovernanceOverviewCard.tsx"),
    "utf8"
  );
  const ekkoBtnMatch = cardSrc.match(
    /data-testid="ceo-enqueue-ekko-render-btn"[\s\S]*?<\/button>/
  );
  assert.ok(ekkoBtnMatch, "Ekko button markup must exist");
  assert.match(ekkoBtnMatch[0], /onClick=\{\(\)\s*=>\s*ceoActions\.onEnqueueEkkoRender\?\.\(\)\}/);

  const studioSrc = fs.readFileSync(
    path.join(SRC_ROOT, "components", "CurioHouseStudio.tsx"),
    "utf8"
  );
  assert.match(studioSrc, /isEnqueueingAudioRef\.current/);
  assert.match(studioSrc, /onEnqueueMarikaAudio:\s*\(\)\s*=>\s*void handleEnqueueMarikaAudio\(\)/);
  assert.match(studioSrc, /isEnqueueingRenderRef\.current/);
  assert.match(studioSrc, /onEnqueueEkkoRender:\s*\(\)\s*=>\s*void handleEnqueueEkkoRender\(\)/);
  const sharedActionMatches = studioSrc.match(/ceoGovernanceActions=\{ceoGovernanceActions\}/g) ?? [];
  assert.equal(
    sharedActionMatches.length,
    2,
    "Desktop and Mobile Sheet InspectionPanel must share ceoGovernanceActions"
  );
});

console.log(`\nALL ${passed}/13 STAGE 2D STEP 2 CEO GOVERNANCE ACTION TESTS PASSED`);
