/**
 * Milestone 3.5D Stage 2A — Unit & Contract Tests for Shared Server Helpers:
 * 1. `resolveTrustedAgentId` & `buildValidatedDomainPayload` (`web/src/lib/ai/domain-payload.ts`)
 *    - Nolan, Tifa, Rohan (Distriklol cameraPlan sanitize & LunaVault strip), Evelyn
 * 2. Migration 008 SQL conflict mapping (`mapWorkerGovernanceRpcError` in `web/src/lib/worker-auth.ts`)
 *    - Dynamically parses every `P0409` reason directly from Migration 008 SQL
 * 3. `deriveCeoAuditSessionRef` (`web/src/lib/worker-auth.ts`)
 *    - Exact SHA-256 `ceo:<24-hex>` format, non-reversible, fail-closed on empty input
 *
 * Run from `web/`:
 *   node tests/stage2a-shared-helpers.test.mjs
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
const REPO_ROOT = path.resolve(WEB_ROOT, "..");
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

const sharedCache = new Map();
const domainPayloadMod = loadTsModule(
  path.join(SRC_ROOT, "lib", "ai", "domain-payload.ts"),
  { "next/server": nextServerMock },
  sharedCache
);
const workerAuthMod = loadTsModule(
  path.join(SRC_ROOT, "lib", "worker-auth.ts"),
  { "next/server": nextServerMock },
  sharedCache
);

const { resolveTrustedAgentId, buildValidatedDomainPayload } = domainPayloadMod;
const { deriveCeoAuditSessionRef, mapWorkerGovernanceRpcError } = workerAuthMod;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeValidNolanOutput() {
  return {
    ideas: [
      {
        title: "Kiko Salah Beli Garam Jadi Gula Pasir di Warung Pak Kumis",
        summary:
          "Kiko disuruh belanja garam untuk mie instan, malah pulang membawa gula pasir 2 kilo dan bikin Bara panik.",
        sourceReference: null,
        relevanceReason: "Komedi salah paham harian di warung tetangga dengan twist receh.",
        duplicateCheck: {
          normalizedTitle:
            "kiko salah beli garam jadi gula pasir di warung pak kumis",
          isPotentialDuplicate: false,
          matchedExistingTitle: null,
          duplicateReason: null,
        },
      },
      {
        title: "Bara Ketiduran di Pos Ronda Saat Lomba Siskamling",
        summary:
          "Bara sok jadi kapten ronda malam tapi malah ketiduran sambil pegang kentongan dan dikerjai Kiko.",
        sourceReference: null,
        relevanceReason: "Situasi absurd ronda malam warga dengan reaksi berlebihan Pak Kumis.",
        duplicateCheck: {
          normalizedTitle:
            "bara ketiduran di pos ronda saat lomba siskamling",
          isPotentialDuplicate: false,
          matchedExistingTitle: null,
          duplicateReason: null,
        },
      },
      {
        title: "Pak Kumis Salah Kirim Stiker di Grup RT Tengah Malam",
        summary:
          "Pak Kumis salah kirim stiker joget ke grup RT yang lagi bahas iuran sampah dan bikin semua bingung.",
        sourceReference: null,
        relevanceReason: "Drama grup WhatsApp RT dengan komedi ekspresi karakter.",
        duplicateCheck: {
          normalizedTitle:
            "pak kumis salah kirim stiker di grup rt tengah malam",
          isPotentialDuplicate: false,
          matchedExistingTitle: null,
          duplicateReason: null,
        },
      },
    ],
  };
}

function makeValidTifaOutput() {
  return {
    hooks: [
      {
        label: "A",
        text: "Cuma disuruh beli garam, Kiko malah bikin satu warung panik total!",
        score: 91,
        isWinner: true,
        rationale: "Pemicu rasa penasaran cepat di 2 detik pertama.",
      },
      {
        label: "B",
        text: "Pernah salah beli bahan masak sampai dimarahi satu rumah?",
        score: 79,
        isWinner: false,
        rationale: "Relatable namun lebih umum.",
      },
      {
        label: "C",
        text: "Ini alasan Kiko dilarang belanja sendirian ke warung Pak Kumis.",
        score: 84,
        isWinner: false,
        rationale: "Bagus tetapi kurang punchy dibanding Hook A.",
      },
    ],
    selectedHookLabel: "A",
    hypeScore: 88,
    estimatedDurationSec: 50,
    fullScript: [
      "Cuma disuruh beli garam, Kiko malah bikin satu warung panik total!",
      "Pagi itu Bara sudah siap masak mie spesial di ruang tamu.",
      "Kiko langsung lari ke warung Pak Kumis sambil menghafal satu kata: garam.",
      "Begitu sampai, Kiko malah terdistraksi promo kerupuk gratis di depan etalase.",
      "Akhirnya Kiko pulang bawa dua kantong gula pasir dan langsung menuangkannya ke panci.",
      "Bara menyeruput kuah pertama, matanya melotot, dan langsung lari mengejar Kiko keliling komplek!",
    ].join("\n"),
  };
}

function makeValidRohanScenes(character, includeCameraPlan) {
  const baseScenes = [
    {
      timeRange: "00:00-00:03",
      durationSec: 3,
      location: "Warung Pak Kumis",
      character,
      expressionOrPose: "kaget sambil pegang kantong belanja",
      camera: "Close-Up",
      highlightText: "SALAH BELI GARAM!",
    },
    {
      timeRange: "00:03-00:06",
      durationSec: 3,
      location: "Ruang Tamu",
      character,
      expressionOrPose: "bingung melihat panci mie",
      camera: "Medium Shot",
      highlightText: "KOK MANIS?!",
    },
    {
      timeRange: "00:06-00:09",
      durationSec: 3,
      location: "Gang Komplek",
      character,
      expressionOrPose: "berlari panik menoleh ke belakang",
      camera: "Wide Shot",
      highlightText: "KABUR DULU!",
    },
  ];

  if (!includeCameraPlan) return baseScenes;

  return baseScenes.map((scene, idx) => ({
    ...scene,
    cameraPlan: {
      preset: idx === 0 ? "snap_zoom_in" : "slow_push_in",
      holdRatio: 0.35,
      bogusExtraField: "must_be_stripped",
    },
  }));
}

function makeValidEvelynOutput() {
  return {
    youtubeShorts: {
      seoTitle: "Kiko Salah Beli Garam di Warung Pak Kumis!",
      caption:
        "Cuma disuruh beli garam, Kiko malah bikin mie Bara jadi kolak. Tonton sampai habis!",
      hashtags: ["#Distriklol", "#KomediShorts", "#KikoBara"],
    },
    tiktok: {
      caption:
        "Niat makan mie gurih malah jadi es teh hangat versi kuah 😂 pernah ngalamin?",
      hashtags: ["#Distriklol", "#KomediAbsurd", "#FYP"],
    },
    instagramReels: {
      caption:
        "Detik-detik Kiko salah beli bumbu dan langsung dikejar Bara keliling komplek!",
      hashtags: ["#Distriklol", "#ReelsKomedi", "#AnimasiLokal"],
    },
    facebookReels: {
      caption:
        "Jangan pernah titip beli bumbu ke Kiko kalau tidak mau panik satu rumah!",
      hashtags: ["#Distriklol", "#ShortsIndonesia", "#CeritaLucu"],
    },
  };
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
  "1. resolveTrustedAgentId: accepts consistent metadata and fails closed on mismatch/unknown",
  async () => {
    assert.equal(
      resolveTrustedAgentId({ agent_id: "Nolan" }, { agent_id: "nolan" }),
      "nolan"
    );
    assert.equal(
      resolveTrustedAgentId({ agent_id: " tifa " }, null),
      "tifa"
    );
    assert.equal(
      resolveTrustedAgentId(null, { agent_id: "ROHAN" }),
      "rohan"
    );
    assert.equal(
      resolveTrustedAgentId({ agent_id: "evelyn" }, { agent_id: "evelyn" }),
      "evelyn"
    );
    // Disagreement -> fail closed
    assert.equal(
      resolveTrustedAgentId({ agent_id: "nolan" }, { agent_id: "tifa" }),
      null
    );
    // Unknown or non-ai_text agent -> fail closed
    assert.equal(
      resolveTrustedAgentId({ agent_id: "marika" }, { agent_id: "marika" }),
      null
    );
    assert.equal(resolveTrustedAgentId(null, null), null);
    assert.equal(resolveTrustedAgentId("nolan", ["nolan"]), null);
  }
);

await runTest(
  "2. buildValidatedDomainPayload (Nolan): maps valid ideas, rejects all-duplicates (409) & incomplete snapshot (400)",
  async () => {
    const validSnap = {
      agent_id: "nolan",
      channel_slug: "distriklol",
      validation_options: {
        channelSlug: "distriklol",
        existingIdeaTitles: ["Episode Lama Tentang Kopi"],
        hasProvidedSource: false,
      },
      domain_context: { has_provided_source: false },
    };

    const okRes = buildValidatedDomainPayload(
      "nolan",
      makeValidNolanOutput(),
      validSnap
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.domainPayload.agent_id, "nolan");
    assert.equal(okRes.domainPayload.ideas.length, 3);
    assert.equal(okRes.domainPayload.ideas[0].source_url, null);

    // All-duplicate -> 409 CONFLICT_DUPLICATE_IDEAS
    const dupOutput = makeValidNolanOutput();
    const dupSnap = {
      ...validSnap,
      validation_options: {
        ...validSnap.validation_options,
        existingIdeaTitles: dupOutput.ideas.map((i) => i.title),
      },
    };
    const dupRes = buildValidatedDomainPayload("nolan", dupOutput, dupSnap);
    assert.equal(dupRes.ok, false);
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.code, "CONFLICT_DUPLICATE_IDEAS");

    // Missing hasProvidedSource -> fail closed 400
    const badSnap = {
      agent_id: "nolan",
      validation_options: { existingIdeaTitles: [] },
      domain_context: {},
    };
    const badRes = buildValidatedDomainPayload(
      "nolan",
      makeValidNolanOutput(),
      badSnap
    );
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 400);
    assert.equal(badRes.code, "VALIDATION_FAILED");

    // Non-object snapshot -> 400
    const nullSnapRes = buildValidatedDomainPayload(
      "nolan",
      makeValidNolanOutput(),
      null
    );
    assert.equal(nullSnapRes.ok, false);
    assert.equal(nullSnapRes.status, 400);
  }
);

await runTest(
  "3. buildValidatedDomainPayload (Tifa): maps hooks/script/scores/idea_id and rejects invalid output",
  async () => {
    const ideaUuid = "11111111-2222-4333-8444-555555555555";
    const snap = {
      agent_id: "tifa",
      channel_slug: "distriklol",
      validation_options: {
        channelSlug: "distriklol",
        targetDurationSec: { min: 45, max: 60 },
      },
      domain_context: { idea_id: ideaUuid },
    };

    const res = buildValidatedDomainPayload("tifa", makeValidTifaOutput(), snap);
    assert.equal(res.ok, true);
    assert.equal(res.domainPayload.agent_id, "tifa");
    assert.equal(res.domainPayload.hook_score, 91);
    assert.equal(res.domainPayload.hype_score, 88);
    assert.equal(res.domainPayload.idea_id, ideaUuid);
    assert.equal(res.domainPayload.hooks_json.length, 3);
    assert.ok(res.domainPayload.selected_script.length > 20);

    // Invalid output -> 400 VALIDATION_FAILED
    const badRes = buildValidatedDomainPayload("tifa", { hooks: [] }, snap);
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 400);
    assert.equal(badRes.code, "VALIDATION_FAILED");
  }
);

await runTest(
  "4. buildValidatedDomainPayload (Rohan): sanitizes Distriklol cameraPlan & strips LunaVault cameraPlan",
  async () => {
    // Distriklol: preserves & sanitizes valid cameraPlan
    const distrikSnap = {
      agent_id: "rohan",
      channel_slug: "distriklol",
      validation_options: {
        channelSlug: "distriklol",
        allowedCharacters: ["Kiko", "Bara", "Pak Kumis"],
      },
      domain_context: { channel_slug: "distriklol" },
    };
    const distrikRes = buildValidatedDomainPayload(
      "rohan",
      { scenes: makeValidRohanScenes("Kiko", true) },
      distrikSnap
    );
    assert.equal(distrikRes.ok, true);
    assert.equal(distrikRes.domainPayload.agent_id, "rohan");
    assert.equal(distrikRes.domainPayload.storyboard_json.length, 3);
    assert.ok(
      distrikRes.domainPayload.storyboard_json[0].cameraPlan,
      "Distriklol scene should retain sanitized cameraPlan"
    );
    assert.equal(
      distrikRes.domainPayload.storyboard_json[0].cameraPlan.preset,
      "snap_zoom_in"
    );
    assert.equal(
      distrikRes.domainPayload.storyboard_json[0].cameraPlan.holdRatio,
      0.35
    );
    assert.equal(
      "bogusExtraField" in
        distrikRes.domainPayload.storyboard_json[0].cameraPlan,
      false,
      "Unknown extra fields inside Distriklol cameraPlan must be stripped"
    );

    // LunaVault: MUST strip cameraPlan from every scene
    const lunaSnap = {
      agent_id: "rohan",
      channel_slug: "lunavault",
      validation_options: {
        channelSlug: "lunavault",
        allowedCharacters: ["Sang Arsiparis"],
      },
      domain_context: { channel_slug: "lunavault" },
    };
    const lunaRes = buildValidatedDomainPayload(
      "rohan",
      { scenes: makeValidRohanScenes("Sang Arsiparis", true) },
      lunaSnap
    );
    assert.equal(lunaRes.ok, true);
    assert.equal(lunaRes.domainPayload.agent_id, "rohan");
    assert.equal(lunaRes.domainPayload.storyboard_json.length, 3);
    for (const scene of lunaRes.domainPayload.storyboard_json) {
      assert.equal(
        scene.cameraPlan,
        undefined,
        "LunaVault scenes MUST have cameraPlan stripped"
      );
    }

    // Missing allowedCharacters -> fail closed 400
    const badSnap = {
      agent_id: "rohan",
      channel_slug: "distriklol",
      validation_options: { channelSlug: "distriklol", allowedCharacters: [] },
    };
    const badRes = buildValidatedDomainPayload(
      "rohan",
      { scenes: makeValidRohanScenes("Kiko", false) },
      badSnap
    );
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 400);
    assert.equal(badRes.code, "VALIDATION_FAILED");
  }
);

await runTest(
  "5. buildValidatedDomainPayload (Evelyn): maps serialized 4-platform captions and rejects invalid payload",
  async () => {
    const snap = {
      agent_id: "evelyn",
      channel_slug: "distriklol",
      validation_options: { channelSlug: "distriklol" },
      domain_context: { channel_slug: "distriklol" },
    };
    const res = buildValidatedDomainPayload(
      "evelyn",
      makeValidEvelynOutput(),
      snap
    );
    assert.equal(res.ok, true);
    assert.equal(res.domainPayload.agent_id, "evelyn");
    assert.equal(res.domainPayload.captions_json.length, 4);
    assert.deepEqual(
      res.domainPayload.captions_json.map((c) => c.platform),
      ["YouTube Shorts", "TikTok", "Instagram Reels", "Facebook Reels"]
    );

    const badRes = buildValidatedDomainPayload("evelyn", { tiktok: {} }, snap);
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 400);
    assert.equal(badRes.code, "VALIDATION_FAILED");
  }
);

await runTest(
  "6. Migration 008 SQL P0409 conflict codes: every code parsed from SQL maps to HTTP 409 with exact code & safe message",
  async () => {
    const migration008Path = path.join(
      REPO_ROOT,
      "supabase",
      "migrations",
      "20261212000200_curiohouse_manual_fallback_governance.sql"
    );
    const sqlText = fs.readFileSync(migration008Path, "utf8");
    const regex =
      /raise exception\s+'([^']+)'\s+using errcode\s*=\s*'P0409'/gi;
    const sqlConflictCodes = new Set();
    let match;
    while ((match = regex.exec(sqlText)) !== null) {
      sqlConflictCodes.add(match[1].trim().toUpperCase());
    }

    assert.equal(
      sqlConflictCodes.size,
      16,
      `Expected 16 unique P0409 codes in Migration 008 SQL, found ${sqlConflictCodes.size}: ${[...sqlConflictCodes].join(", ")}`
    );

    for (const reasonCode of sqlConflictCodes) {
      const resp = mapWorkerGovernanceRpcError({
        code: "P0409",
        message: reasonCode,
      });
      assert.equal(
        resp.status,
        409,
        `SQL conflict ${reasonCode} must map to HTTP 409`
      );
      assert.equal(
        resp.headers.get("cache-control"),
        "no-store, no-cache, must-revalidate"
      );
      const body = await resp.json();
      assert.equal(body.ok, false);
      assert.equal(
        body.code,
        reasonCode,
        `SQL conflict ${reasonCode} must preserve exact code instead of generic CONFLICT`
      );
      assert.equal(typeof body.error, "string");
      assert.ok(body.error.length >= 10);
      assert.ok(
        !/select |update |pg_catalog|worker_fallback_attempts/i.test(
          body.error
        ),
        `Error message for ${reasonCode} must not leak SQL internals`
      );
    }

    // Verify non-P0409 & unknown P0409 mappings remain safe
    const badArgResp = mapWorkerGovernanceRpcError({
      code: "22023",
      message: "INVALID_IDEMPOTENCY_KEY",
    });
    assert.equal(badArgResp.status, 400);
    assert.equal((await badArgResp.json()).code, "BAD_REQUEST");

    const notFoundResp = mapWorkerGovernanceRpcError({
      code: "P0002",
      message: "JOB_NOT_FOUND",
    });
    assert.equal(notFoundResp.status, 404);
    assert.equal((await notFoundResp.json()).code, "NOT_FOUND");

    const internalResp = mapWorkerGovernanceRpcError({
      code: "P0001",
      message: "FALLBACK_POLICY_NOT_CONFIGURED",
    });
    assert.equal(internalResp.status, 500);
    assert.equal((await internalResp.json()).code, "INTERNAL_ERROR");

    const unknownConflictResp = mapWorkerGovernanceRpcError({
      code: "P0409",
      message: "UNLISTED_FUTURE_CONFLICT",
    });
    assert.equal(unknownConflictResp.status, 409);
    assert.equal((await unknownConflictResp.json()).code, "CONFLICT");
  }
);

await runTest(
  "7. deriveCeoAuditSessionRef: deterministic SHA-256 ceo:<24-hex>, non-reversible, fail-closed on empty input",
  async () => {
    const sampleToken = "eyJleHAiOjE5OTk5OTk5OTl9.super-secret-ceo-session-token";
    const expectedHex = createHash("sha256")
      .update(sampleToken, "utf8")
      .digest("hex")
      .slice(0, 24);
    const ref = deriveCeoAuditSessionRef(sampleToken);

    assert.equal(ref, `ceo:${expectedHex}`);
    assert.match(ref, /^ceo:[0-9a-f]{24}$/);
    assert.ok(!ref.includes("super-secret"));
    assert.equal(deriveCeoAuditSessionRef(sampleToken), ref);
    assert.notEqual(
      deriveCeoAuditSessionRef(`${sampleToken}-other`),
      ref
    );

    assert.throws(() => deriveCeoAuditSessionRef(""));
    assert.throws(() => deriveCeoAuditSessionRef(null));
    assert.throws(() => deriveCeoAuditSessionRef(undefined));
  }
);

const failed = results.filter((r) => !r.ok);
console.log(
  `\nSummary: ${results.length - failed.length} passed, ${failed.length} failed (total ${results.length})`
);
if (failed.length > 0) {
  process.exit(1);
}
