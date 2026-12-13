/**
 * Milestone 3.5D Stage 2D — Step 1 Offline UI Governance Tests
 * Targets:
 * - `web/src/components/TopHud.tsx`
 * - `web/src/components/GovernanceOverviewCard.tsx`
 * - `web/src/components/AgentAiTextJobCard.tsx`
 * - `web/src/components/InspectionPanel.tsx`
 * - `web/src/components/CurioHouseStudio.tsx`
 *
 * Verifies all 10 mandatory Stage 2D Step 1 test cases using real React SSR
 * (`renderToStaticMarkup`) with zero network calls and zero mutations.
 *
 * Run from `web/`:
 *   node tests/stage2d-step1-governance-ui.test.mjs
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
const ATTEMPT_ID = "40000000-0000-4000-8000-000000000001";
const QUARANTINE_ID = "50000000-0000-4000-8000-000000000001";

function makeBaseSnapshot(overrides = {}) {
  const defaultEmployees = {
    boss: {
      id: "boss",
      deskNumber: "BOS",
      name: "Bos (CEO)",
      role: "Pemberi Misi & Approver",
      accentColor: "#E6B84C",
      state: "waiting_approval",
      bubbleText: "Menunggu keputusan Bos.",
      currentEpisodeId: EPISODE_ID,
      updatedAt: "2026-12-13T10:00:00.000Z",
    },
    nolan: {
      id: "nolan",
      deskNumber: "01",
      name: "Nolan",
      role: "Kepala Riset & Ide",
      accentColor: "#4E7EA8",
      state: "done",
      bubbleText: "Riset selesai.",
      currentEpisodeId: EPISODE_ID,
      updatedAt: "2026-12-13T10:00:00.000Z",
    },
    tifa: {
      id: "tifa",
      deskNumber: "02",
      name: "Tifa",
      role: "Penulis Naskah",
      accentColor: "#C85A53",
      state: "done",
      bubbleText: "Naskah siap.",
      currentEpisodeId: EPISODE_ID,
      updatedAt: "2026-12-13T10:00:00.000Z",
    },
    rohan: {
      id: "rohan",
      deskNumber: "03",
      name: "Rohan",
      role: "Sutradara Visual",
      accentColor: "#4F9A6A",
      state: "error",
      bubbleText: "Job AI Text gagal.",
      currentEpisodeId: EPISODE_ID,
      updatedAt: "2026-12-13T10:00:00.000Z",
    },
    marika: {
      id: "marika",
      deskNumber: "04",
      name: "Marika",
      role: "Audio & SFX",
      accentColor: "#E6B84C",
      state: "idle",
      bubbleText: "Standby.",
      currentEpisodeId: null,
      updatedAt: "2026-12-13T10:00:00.000Z",
    },
    ekko: {
      id: "ekko",
      deskNumber: "05",
      name: "Ekko",
      role: "Video Editor & Render",
      accentColor: "#C85A53",
      state: "idle",
      bubbleText: "Standby.",
      currentEpisodeId: null,
      updatedAt: "2026-12-13T10:00:00.000Z",
    },
    evelyn: {
      id: "evelyn",
      deskNumber: "06",
      name: "Evelyn",
      role: "Manajer Sosmed",
      accentColor: "#4E7EA8",
      state: "idle",
      bubbleText: "Standby.",
      currentEpisodeId: null,
      updatedAt: "2026-12-13T10:00:00.000Z",
    },
  };

  return {
    ok: true,
    mode: "live",
    updatedAt: "2026-12-13T10:00:00.000Z",
    fingerprint: "fp-initial-001",
    channels: [
      {
        id: CHANNEL_ID,
        slug: "distriklol",
        name: "Distriklol",
        styleType: "hybrid_25d",
        voiceId: "id-ID-ArdiNeural",
        totalFinishedVideos: 4,
        episodeCode: "EP-005",
        episodeTitle: "Kiko vs Kipas Angin",
        progressPercent: 60,
        waitingApproval: true,
        approvalCheckpoint: "Approval Naskah & Storyboard",
        metrics: {
          hookScore: 88,
          sceneCount: 8,
          durationSec: 32,
          hypeScore: 91,
        },
        latestEpisode: {
          id: EPISODE_ID,
          episodeNumber: 5,
          title: "Kiko vs Kipas Angin",
          status: "waiting_script_approval",
          hooksJson: [
            { label: "A", text: "Hook A", score: 88, isWinner: true },
          ],
          selectedScript: "Baris 1\nBaris 2",
          storyboardJson: [],
          captionsJson: [],
          audioUrl: null,
          videoUrl: null,
          hookScore: 88,
          hypeScore: 91,
          updatedAt: "2026-12-13T10:00:00.000Z",
        },
        recentIdeas: [],
      },
    ],
    employees: defaultEmployees,
    governance: {
      workerPresence: {
        offlineThresholdSeconds: 90,
        workers: [
          {
            workerId: "worker-laptop-01",
            reportedStatus: "online",
            effectiveStatus: "online",
            isOnline: true,
            quarantined: false,
            lastSeenAt: "2026-12-13T09:59:45.000Z",
          },
        ],
      },
      heavyComputeLease: {
        resourceKey: "heavy_compute",
        status: "quarantined",
        fencingToken: 7,
        holderWorkerId: null,
        holderJobId: null,
        leaseExpiresAt: null,
        quarantineId: QUARANTINE_ID,
        quarantineEpoch: 2,
        quarantineReason: "WAIT_ABANDONED detected on mutex startup",
        quarantinedAt: "2026-12-13T09:55:00.000Z",
        updatedAt: "2026-12-13T09:55:00.000Z",
      },
      aiTextJobs: [
        {
          id: JOB_ID,
          episodeId: EPISODE_ID,
          agentId: "rohan",
          status: "failed",
          attempts: 2,
          maxAttempts: 3,
          fallbackCount: 1,
          isLocked: false,
          lastError: "provider_timeout: Antigravity CLI timed out",
          providerUsed: "antigravity_cli",
          createdAt: "2026-12-13T09:50:00.000Z",
          updatedAt: "2026-12-13T09:58:00.000Z",
          // Simulate extra accidental sensitive keys that MUST NEVER be rendered
          prompt: "SECRET_PROMPT_LEAK",
          resultJson: { secret: "SECRET_RESULT_JSON" },
          configSnapshotJson: { token: "SECRET_CONFIG_SNAPSHOT" },
        },
      ],
      fallbackAttempts: [
        {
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
          errorMessage: "Provider timed out before response completed",
          claimedAt: "2026-12-13T09:59:00.000Z",
          startedAt: "2026-12-13T09:59:01.000Z",
          finishedAt: null,
          updatedAt: "2026-12-13T10:00:00.000Z",
          // Simulate extra sensitive keys that MUST NEVER be rendered
          ceoSessionRef: "CEO_SESSION_REF_SECRET",
          ceoApprovalReason: "CEO_APPROVAL_REASON_SECRET",
          idempotencyKey: "IDEMPOTENCY_SECRET_KEY",
        },
      ],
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
    ...overrides,
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const baseOverrides = {
  "next/navigation": { useRouter: () => ({ replace: () => {} }) },
  "@/components/LogoutButton": {
    LogoutButton: () => React.createElement("button", { type: "button" }, "Lock"),
  },
  "@/components/PixelSprites": {
    PixelCharacterSprite: () => React.createElement("span", null, "sprite"),
  },
  "@/components/IsometricOfficeCanvas": {
    IsometricOfficeCanvas: () => React.createElement("div", { "data-testid": "office-canvas" }, "canvas"),
  },
  "@/components/BottomHud": {
    BottomHud: () => React.createElement("div", { "data-testid": "bottom-hud" }, "bottom-hud"),
  },
};

const adapter = loadTsxModule(path.join(SRC_ROOT, "lib", "studio-adapter.ts"));
const { TopHud } = loadTsxModule(
  path.join(SRC_ROOT, "components", "TopHud.tsx"),
  baseOverrides
);
const { GovernanceOverviewCard } = loadTsxModule(
  path.join(SRC_ROOT, "components", "GovernanceOverviewCard.tsx"),
  baseOverrides
);
const { AgentAiTextJobCard } = loadTsxModule(
  path.join(SRC_ROOT, "components", "AgentAiTextJobCard.tsx"),
  baseOverrides
);
const { InspectionPanel } = loadTsxModule(
  path.join(SRC_ROOT, "components", "InspectionPanel.tsx"),
  baseOverrides
);

// Test 1: Governance view-model wired to root CurioHouseStudio UI
test("1. Governance view-model is wired to CurioHouseStudio root UI", () => {
  const snapshot = makeBaseSnapshot();
  const streamState = {
    snapshot,
    isLoading: false,
    connectionStatus: "live",
    error: null,
    refreshNow: async () => {},
    applySnapshot: () => {},
  };

  const { CurioHouseStudio } = loadTsxModule(
    path.join(SRC_ROOT, "components", "CurioHouseStudio.tsx"),
    {
      ...baseOverrides,
      "@/hooks/use-studio-stream": {
        useStudioStream: () => streamState,
      },
    }
  );

  const html = renderToStaticMarkup(React.createElement(CurioHouseStudio));
  assert.match(html, /data-testid="tophud-worker-presence"/);
  assert.match(html, /data-testid="tophud-quarantine-alert"/);
  assert.match(html, /data-testid="governance-overview-card"/);
  assert.match(html, /worker-laptop-01/);
  assert.match(html, /WAIT_ABANDONED detected on mutex startup/);
});

// Test 2: Worker Presence and Heavy Compute Quarantine displayed separately
test("2. Worker Presence and Heavy Compute Quarantine are displayed as distinct states", () => {
  const snapshot = makeBaseSnapshot();
  const governance = adapter.mapSnapshotToGovernanceView(snapshot);
  const channel = adapter.mapSnapshotToLiveChannels(snapshot).distriklol;

  const topHudHtml = renderToStaticMarkup(
    React.createElement(TopHud, {
      activeChannel: "distriklol",
      channel,
      governance,
      onSwitchChannel: () => {},
    })
  );
  assert.match(topHudHtml, /data-testid="tophud-worker-presence"[^>]*>.*Worker: Online/);
  assert.match(topHudHtml, /data-testid="tophud-quarantine-alert"[^>]*>.*QUARANTINE/);

  const overviewHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, { governance })
  );
  assert.match(overviewHtml, /data-testid="governance-worker-presence"/);
  assert.match(overviewHtml, /data-testid="governance-heavy-compute"/);
  assert.match(overviewHtml, /data-testid="governance-quarantine-detail"/);
  assert.match(overviewHtml, /Online/);
  assert.match(overviewHtml, /Quarantined/);
  assert.match(overviewHtml, /#7/); // fencingToken
  assert.match(overviewHtml, /#2/); // quarantineEpoch
});

// Test 3: Empty state when no Worker has reported presence
test("3. Empty state renders cleanly when Worker has not reported presence", () => {
  const snapshot = makeBaseSnapshot();
  snapshot.governance.workerPresence.workers = [];
  snapshot.governance.heavyComputeLease.status = "free";
  snapshot.governance.heavyComputeLease.quarantineId = null;
  snapshot.governance.heavyComputeLease.quarantineReason = null;
  snapshot.governance.heavyComputeLease.quarantinedAt = null;

  const governance = adapter.mapSnapshotToGovernanceView(snapshot);
  const channel = adapter.mapSnapshotToLiveChannels(snapshot).distriklol;

  const topHudHtml = renderToStaticMarkup(
    React.createElement(TopHud, {
      activeChannel: "distriklol",
      channel,
      governance,
      onSwitchChannel: () => {},
    })
  );
  assert.match(topHudHtml, /Worker: Belum Ada/);
  assert.doesNotMatch(topHudHtml, /data-testid="tophud-quarantine-alert"/);

  const overviewHtml = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, { governance })
  );
  assert.match(overviewHtml, /data-testid="governance-presence-empty"/);
  assert.doesNotMatch(overviewHtml, /\bnull\b|\bundefined\b/);
});

// Test 4: Empty state when there are no AI Text jobs for an agent
test("4. Empty state renders cleanly when no AI Text job exists for agent", () => {
  const html = renderToStaticMarkup(
    React.createElement(AgentAiTextJobCard, {
      agentId: "nolan",
      episodeId: EPISODE_ID,
      jobs: [],
      maxAttemptsPerJob: 2,
    })
  );
  assert.match(html, /data-testid="agent-ai-text-empty-nolan"/);
  assert.match(html, /Belum ada pekerjaan AI Text/);
  assert.doesNotMatch(html, /\bnull\b|\bundefined\b/);
});

// Test 5: Draining status and drain deadline displayed properly
test("5. Draining fallback attempt displays status, termination state, and drain deadline", () => {
  const snapshot = makeBaseSnapshot();
  const governance = adapter.mapSnapshotToGovernanceView(snapshot);
  const rohanJobs = governance.aiTextJobs.filter((j) => j.agentId === "rohan");

  const html = renderToStaticMarkup(
    React.createElement(AgentAiTextJobCard, {
      agentId: "rohan",
      episodeId: EPISODE_ID,
      jobs: rohanJobs,
      maxAttemptsPerJob: governance.fallbackPolicy.maxAttemptsPerJob,
    })
  );
  assert.match(html, /Draining/);
  assert.match(html, /unconfirmed/);
  assert.match(html, /2026-12-13 10:05:00 UTC/);
  assert.match(html, /\[provider_timeout\]/);
  assert.match(html, /Provider timed out before response completed/);
});

// Test 6: Attempts and fallback count match snapshot values
test("6. Attempts and fallback count match snapshot accurately", () => {
  const snapshot = makeBaseSnapshot();
  const governance = adapter.mapSnapshotToGovernanceView(snapshot);
  const rohanJobs = governance.aiTextJobs.filter((j) => j.agentId === "rohan");

  const html = renderToStaticMarkup(
    React.createElement(AgentAiTextJobCard, {
      agentId: "rohan",
      episodeId: EPISODE_ID,
      jobs: rohanJobs,
      maxAttemptsPerJob: governance.fallbackPolicy.maxAttemptsPerJob,
    })
  );
  assert.match(html, />2\/3</);
  assert.match(html, />1\/2</);
  assert.match(html, /Attempt #1\/2/);
  assert.match(html, /antigravity_cli/);
});

// Test 7: Fallback policy values match adapter DTO
test("7. Fallback policy values match adapter data", () => {
  const snapshot = makeBaseSnapshot();
  const governance = adapter.mapSnapshotToGovernanceView(snapshot);

  const html = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, { governance })
  );
  assert.match(html, /data-testid="governance-fallback-policy"/);
  assert.match(html, /15s/);
  assert.match(html, />3</);
  assert.match(html, /45s/);
  assert.match(html, /120s/);
  assert.match(html, /30s/);
  assert.match(html, />2</);
});

// Test 8: Sensitive data never rendered & zero mutation controls exist in governance UI
test("8. Sensitive fields are never rendered and governance UI contains zero mutation actions", () => {
  const snapshot = makeBaseSnapshot();
  const governance = adapter.mapSnapshotToGovernanceView(snapshot);
  const channel = adapter.mapSnapshotToLiveChannels(snapshot).distriklol;

  const bossHtml = renderToStaticMarkup(
    React.createElement(InspectionPanel, {
      channel,
      selectedAgentId: "boss",
      activeEpisodeId: EPISODE_ID,
      governance,
      onSelectAgent: () => {},
      onApprove: () => {},
      onRequestRevision: () => {},
    })
  );
  const rohanHtml = renderToStaticMarkup(
    React.createElement(InspectionPanel, {
      channel,
      selectedAgentId: "rohan",
      activeEpisodeId: EPISODE_ID,
      governance,
      onSelectAgent: () => {},
      onApprove: () => {},
      onRequestRevision: () => {},
    })
  );

  const combined = bossHtml + rohanHtml;
  for (const forbidden of [
    "SECRET_PROMPT_LEAK",
    "SECRET_RESULT_JSON",
    "SECRET_CONFIG_SNAPSHOT",
    "CEO_SESSION_REF_SECRET",
    "CEO_APPROVAL_REASON_SECRET",
    "IDEMPOTENCY_SECRET_KEY",
  ]) {
    assert.ok(!combined.includes(forbidden), `Sensitive string leaked: ${forbidden}`);
  }

  // Verify GovernanceOverviewCard and AgentAiTextJobCard have ZERO <button> elements
  const overviewOnly = renderToStaticMarkup(
    React.createElement(GovernanceOverviewCard, { governance })
  );
  const jobCardOnly = renderToStaticMarkup(
    React.createElement(AgentAiTextJobCard, {
      agentId: "rohan",
      episodeId: EPISODE_ID,
      jobs: governance.aiTextJobs,
      maxAttemptsPerJob: 2,
    })
  );
  assert.doesNotMatch(overviewOnly, /<button\b/i);
  assert.doesNotMatch(jobCardOnly, /<button\b/i);

  // Verify source files do not reference mutation governance endpoints
  for (const rel of [
    "components/GovernanceOverviewCard.tsx",
    "components/AgentAiTextJobCard.tsx",
    "components/TopHud.tsx",
    "components/InspectionPanel.tsx",
    "components/CurioHouseStudio.tsx",
  ]) {
    const src = fs.readFileSync(path.join(SRC_ROOT, rel), "utf8");
    for (const forbiddenPath of [
      "/api/worker/ai-text/enqueue",
      "/api/studio/quarantine/clear",
      "/api/studio/ai-text/manual-fallback",
    ]) {
      assert.ok(
        !src.includes(forbiddenPath),
        `Read-only Stage 2D Step 1 must not reference ${forbiddenPath} in ${rel}`
      );
    }
  }
});

// Test 9: SSE snapshot updates refresh governance display
test("9. SSE snapshot update refreshes governance UI state", () => {
  const snap1 = makeBaseSnapshot();
  snap1.governance.workerPresence.workers = [];
  snap1.governance.heavyComputeLease.status = "free";
  snap1.governance.heavyComputeLease.quarantineId = null;
  snap1.governance.heavyComputeLease.quarantineReason = null;

  const snap2 = makeBaseSnapshot();
  snap2.fingerprint = "fp-sse-update-002";
  snap2.governance.workerPresence.workers = [
    {
      workerId: "worker-laptop-02",
      reportedStatus: "busy",
      effectiveStatus: "busy",
      isOnline: true,
      quarantined: false,
      lastSeenAt: "2026-12-13T10:01:00.000Z",
    },
  ];

  let currentSnapshot = snap1;
  const { CurioHouseStudio } = loadTsxModule(
    path.join(SRC_ROOT, "components", "CurioHouseStudio.tsx"),
    {
      ...baseOverrides,
      "@/hooks/use-studio-stream": {
        useStudioStream: () => ({
          snapshot: currentSnapshot,
          isLoading: false,
          connectionStatus: "live",
          error: null,
          refreshNow: async () => {},
          applySnapshot: () => {},
        }),
      },
    }
  );

  const htmlBefore = renderToStaticMarkup(React.createElement(CurioHouseStudio));
  assert.match(htmlBefore, /Worker: Belum Ada/);
  assert.doesNotMatch(htmlBefore, /data-testid="tophud-quarantine-alert"/);

  currentSnapshot = snap2;
  const htmlAfter = renderToStaticMarkup(React.createElement(CurioHouseStudio));
  assert.match(htmlAfter, /Worker: Busy/);
  assert.match(htmlAfter, /data-testid="tophud-quarantine-alert"/);
  assert.match(htmlAfter, /worker-laptop-02/);
});

// Test 10: Existing live channel mapping and CEO approval UI remain intact
test("10. Existing live channel mapping and CEO approval UI have zero regressions", () => {
  const snapshot = makeBaseSnapshot();
  const governance = adapter.mapSnapshotToGovernanceView(snapshot);
  const liveChannels = adapter.mapSnapshotToLiveChannels(snapshot);
  assert.ok(liveChannels.distriklol);
  assert.equal(liveChannels.distriklol.episodeCode, "EP-005");
  assert.equal(liveChannels.distriklol.waitingApproval, true);

  const html = renderToStaticMarkup(
    React.createElement(InspectionPanel, {
      channel: liveChannels.distriklol,
      selectedAgentId: "boss",
      activeEpisodeId: EPISODE_ID,
      governance,
      onSelectAgent: () => {},
      onApprove: () => {},
      onRequestRevision: () => {},
    })
  );
  assert.match(html, /HUMAN-IN-THE-LOOP APPROVAL/);
  assert.match(html, /✓ Approve/);
  assert.match(html, /↺ Revisi/);
  assert.match(html, /Approval Naskah &amp; Storyboard/);
  assert.match(html, /data-testid="governance-overview-card"/);
});

console.log(`\nALL ${passed}/10 STAGE 2D STEP 1 GOVERNANCE UI TESTS PASSED`);
