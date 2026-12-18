/**
 * Phase 1D.3.2 — Unit Tests for AI Readiness Endpoint & 4 Agent Prompt Contracts
 *
 * 100% offline: zero external AI requests, zero real secrets, zero Supabase mutations.
 *
 * Run from `web/`:
 *   node tests/ai-readiness-and-contracts.test.mjs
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

const moduleCache = new Map();

function loadTsModule(filePath, overrides = {}) {
  const abs = path.resolve(filePath);
  const cacheKey = `${abs}::${Object.keys(overrides).sort().join(",")}`;
  if (moduleCache.has(cacheKey)) return moduleCache.get(cacheKey).exports;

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
  moduleCache.set(cacheKey, mod);

  const localRequire = (specifier) => {
    if (specifier in overrides) return overrides[specifier];
    if (specifier === "server-only") return {};
    if (specifier.startsWith("@/")) {
      const base = path.join(SRC_ROOT, specifier.slice(2));
      const target = fs.existsSync(`${base}.ts`)
        ? `${base}.ts`
        : path.join(base, "index.ts");
      return loadTsModule(target, overrides);
    }
    return require(specifier);
  };

  const fn = new Function("require", "module", "exports", outputText);
  fn(localRequire, mod, mod.exports);
  return mod.exports;
}

const { buildAiReadinessResponse } = loadTsModule(
  path.join(SRC_ROOT, "lib/ai/readiness.ts")
);
const contracts = loadTsModule(path.join(SRC_ROOT, "lib/ai/contracts/index.ts"));
const { generateStructuredJson } = loadTsModule(
  path.join(SRC_ROOT, "lib/ai/router.ts")
);

// Load GET /api/ai/readiness route handler with minimal NextResponse mock + real auth verification stub
const nextServerMock = {
  NextResponse: {
    json(body, init = {}) {
      return {
        status: init.status ?? 200,
        headers: new Headers(init.headers ?? {}),
        json: async () => body,
      };
    },
  },
};

let activeVerifySession = async () => false;

const readinessRoute = loadTsModule(
  path.join(SRC_ROOT, "app/api/ai/readiness/route.ts"),
  {
    "next/server": nextServerMock,
    "@/lib/auth": {
      SESSION_COOKIE_NAME: "curiohouse_session",
      verifySessionToken: (token) => activeVerifySession(token),
    },
  }
);

function loadReadinessRoute(verifySessionImpl) {
  activeVerifySession = verifySessionImpl;
  return readinessRoute;
}

function makeFakeRequest(cookieValue) {
  return {
    cookies: {
      get(name) {
        if (name === "curiohouse_session" && cookieValue !== undefined) {
          return { value: cookieValue };
        }
        return undefined;
      },
    },
  };
}

function withEnv(overrides, fn) {
  const backup = {};
  const keys = [
    "GEMINI_API_KEY",
    "GROQ_API_KEY",
    "OPENROUTER_API_KEY",
    "GEMINI_MODEL",
    "GROQ_MODEL",
    "OPENROUTER_MODEL",
  ];
  for (const k of keys) {
    backup[k] = process.env[k];
    if (Object.prototype.hasOwnProperty.call(overrides, k)) {
      if (overrides[k] === undefined) delete process.env[k];
      else process.env[k] = overrides[k];
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of keys) {
        if (backup[k] === undefined) delete process.env[k];
        else process.env[k] = backup[k];
      }
    });
}

const DISTRIKLOL_DNA = {
  slug: "distriklol",
  name: "Distriklol",
  styleType: "hybrid_25d",
  tonePrompt: "Komedi absurd Bahasa Indonesia santai (gue/lo), tempo cepat.",
  voiceId: "id-ID-ArdiNeural",
  characterManifest: { characters: ["Kiko", "Bara", "Pak Kumis"] },
};

const LUNAVAULT_DNA = {
  slug: "lunavault",
  name: "LunaVault",
  styleType: "documentary_collage",
  tonePrompt: "Storytelling misteri & konspirasi sejarah, suara berat tenang.",
  voiceId: "id-ID-ArdiNeural",
  characterManifest: { characters: ["Sang Arsiparis"] },
};

const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS: ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`FAIL: ${name}\n`, err);
    process.exitCode = 1;
  }
}

async function run() {
  // --- A. AI READINESS ENDPOINT TESTS ---

  await test("1. GET /api/ai/readiness menolak sesi tidak valid / tanpa cookie -> 401", async () => {
    const route = loadReadinessRoute(async () => false);
    const resMissing = await route.GET(makeFakeRequest(undefined));
    const bodyMissing = await resMissing.json();
    assert.equal(resMissing.status, 401);
    assert.equal(bodyMissing.ok, false);
    assert.match(resMissing.headers.get("cache-control") || "", /no-store/);

    const resInvalid = await route.GET(makeFakeRequest("tampered.token"));
    assert.equal(resInvalid.status, 401);
  });

  await test("2. GET /api/ai/readiness dengan sesi CEO valid -> 200 & status config_only", async () => {
    await withEnv(
      {
        GEMINI_API_KEY: "dummy-gemini-secret-111",
        GROQ_API_KEY: undefined,
        OPENROUTER_API_KEY: "dummy-openrouter-secret-333",
        GEMINI_MODEL: undefined,
        GROQ_MODEL: undefined,
        OPENROUTER_MODEL: undefined,
      },
      async () => {
        const route = loadReadinessRoute(async (tok) => tok === "valid-ceo-cookie");
        const res = await route.GET(makeFakeRequest("valid-ceo-cookie"));
        const body = await res.json();

        assert.equal(res.status, 200);
        assert.equal(body.ok, true);
        assert.equal(body.mode, "config_only");
        assert.deepEqual(body.fallbackOrder, ["gemini", "groq", "openrouter"]);
        assert.equal(body.configuredCount, 2);
        assert.equal(body.hasAnyProvider, true);
        assert.equal(body.providers.gemini.configured, true);
        assert.equal(body.providers.gemini.model, "gemini-2.5-flash");
        assert.equal(body.providers.groq.configured, false);
        assert.equal(body.providers.groq.model, "llama-3.3-70b-versatile");
        assert.equal(body.providers.openrouter.configured, true);
        assert.equal(body.providers.openrouter.model, "openrouter/free");
        assert.match(res.headers.get("cache-control") || "", /no-store/);
      }
    );
  });

  await test("3. Readiness ketika 0 provider configured -> hasAnyProvider false & tidak bocor secret", async () => {
    await withEnv(
      {
        GEMINI_API_KEY: undefined,
        GROQ_API_KEY: undefined,
        OPENROUTER_API_KEY: undefined,
      },
      async () => {
        const dto = buildAiReadinessResponse("2026-11-28T00:00:00.000Z");
        assert.equal(dto.configuredCount, 0);
        assert.equal(dto.hasAnyProvider, false);
        assert.equal(dto.providers.gemini.configured, false);
        assert.equal(dto.providers.groq.configured, false);
        assert.equal(dto.providers.openrouter.configured, false);
      }
    );
  });

  await test("4. Readiness tidak pernah membocorkan API key dalam serialized JSON", async () => {
    const secrets = {
      GEMINI_API_KEY: "AIza-VERY-SECRET-GEMINI-KEY-987654",
      GROQ_API_KEY: "gsk_VERY_SECRET_GROQ_KEY_123456",
      OPENROUTER_API_KEY: "sk-or-v1-VERY-SECRET-OPENROUTER-KEY-555555",
    };
    await withEnv(secrets, async () => {
      const dto = buildAiReadinessResponse("2026-11-28T00:00:00.000Z");
      const raw = JSON.stringify(dto);
      assert.ok(!raw.includes(secrets.GEMINI_API_KEY));
      assert.ok(!raw.includes(secrets.GROQ_API_KEY));
      assert.ok(!raw.includes(secrets.OPENROUTER_API_KEY));
      assert.equal(dto.configuredCount, 3);
    });
  });

  // --- B. NOLAN CONTRACT TESTS ---

  await test("5. Nolan prompt builder & output validator (3-5 ide + anti-duplicate cross-check)", async () => {
    const input = {
      channelDna: DISTRIKLOL_DNA,
      topicOrReference: { topic: "Antrean minimarket" },
      existingIdeaHistory: [{ title: "Kiko Salah Naik Angkot" }],
      desiredCount: 3,
    };
    assert.equal(contracts.validateNolanInput(input).valid, true);

    const prompt = contracts.buildNolanPrompt(input);
    assert.match(prompt.userPrompt, /Distriklol/);
    assert.match(prompt.userPrompt, /Kiko Salah Naik Angkot/);
    assert.match(prompt.systemPrompt, /JANGAN mengarang URL/i);

    const validOutput = {
      ideas: [
        {
          title: "Kiko Beli Es Batu Malah Dapat Batu Bata",
          summary: "Kiko salah dengar pesanan di warung Pak Kumis.",
          sourceReference: null,
          relevanceReason: "Cocok dengan komedi absurd cepat Distriklol.",
          duplicateCheck: {
            normalizedTitle: "kiko beli es batu malah dapat batu bata",
            isPotentialDuplicate: false,
            matchedExistingTitle: null,
            duplicateReason: null,
          },
        },
        {
          title: "Kiko Salah Naik Angkot",
          summary: "Premis yang kebetulan sama persis dengan riwayat.",
          sourceReference: null,
          relevanceReason: "Relate sehari-hari.",
          duplicateCheck: {
            normalizedTitle: "kiko salah naik angkot",
            isPotentialDuplicate: false,
            matchedExistingTitle: null,
            duplicateReason: null,
          },
        },
        {
          title: "Bara Menang Lomba Tidur Sambil Berdiri",
          summary: "Bara mengalahkan seluruh warga distrik dengan ekspresi datar.",
          sourceReference: null,
          relevanceReason: "Memanfaatkan karakter Bara.",
          duplicateCheck: {
            normalizedTitle: "bara menang lomba tidur sambil berdiri",
            isPotentialDuplicate: false,
            matchedExistingTitle: null,
            duplicateReason: null,
          },
        },
      ],
    };

    const validated = contracts.validateNolanOutput(validOutput, [
      "Kiko Salah Naik Angkot",
    ]);
    assert.equal(validated.valid, true);
    assert.equal(validated.value.ideas.length, 3);
    // Server-side cross-check catches exact duplicate even if model returned false!
    assert.equal(validated.value.ideas[1].duplicateCheck.isPotentialDuplicate, true);
    assert.equal(
      validated.value.ideas[1].duplicateCheck.matchedExistingTitle,
      "Kiko Salah Naik Angkot"
    );
  });

  await test("6. Nolan menolak jumlah ide <3 / >5 atau duplikat dalam batch yang sama", async () => {
    const tooFew = contracts.validateNolanOutput({ ideas: [] });
    assert.equal(tooFew.valid, false);

    const dupInBatch = contracts.validateNolanOutput({
      ideas: [1, 2, 3].map(() => ({
        title: "Judul Sama Persis",
        summary: "Ringkasan",
        sourceReference: null,
        relevanceReason: "Alasan",
        duplicateCheck: {
          normalizedTitle: "judul sama persis",
          isPotentialDuplicate: false,
          matchedExistingTitle: null,
          duplicateReason: null,
        },
      })),
    });
    assert.equal(dupInBatch.valid, false);
  });

  // --- C. TIFA CONTRACT TESTS ---

  await test("7. Tifa prompt builder & output validator (3 hook A/B/C + skrip 45-60s)", async () => {
    const input = {
      channelDna: LUNAVAULT_DNA,
      selectedIdea: {
        title: "Sinyal Radio 1977 yang Tidak Pernah Terulang",
        summary: "Anomali sinyal luar angkasa 72 detik.",
        sourceReference: null,
      },
    };
    assert.equal(contracts.validateTifaInput(input).valid, true);

    const prompt = contracts.buildTifaPrompt(input);
    assert.match(prompt.userPrompt, /LunaVault/);
    assert.match(prompt.userPrompt, /45–60 detik/);

    const validOutput = {
      hooks: [
        { label: "A", text: "Hook A misterius", score: 78, rationale: "Cukup kuat", isWinner: false },
        { label: "B", text: "Berkas dibuka: 72 detik yang membungkam astronom.", score: 94, rationale: "Paling memicu rasa ingin tahu", isWinner: true },
        { label: "C", text: "Hook C alternatif", score: 81, rationale: "Jelas namun kurang tegang", isWinner: false },
      ],
      selectedHookLabel: "B",
      hypeScore: 91,
      estimatedDurationSec: 54,
      fullScript: "Berkas dibuka...\nPada Agustus 1977...\nMenurutmu ini kebetulan?",
    };

    const validated = contracts.validateTifaOutput(validOutput);
    assert.equal(validated.valid, true);
    assert.equal(validated.value.selectedHookLabel, "B");
    assert.equal(validated.value.hookScore, 94);
    assert.equal(validated.value.estimatedDurationSec, 54);
  });

  await test("8. Tifa menolak hook mismatch, durasi di luar 45-60s, atau skor tidak valid", async () => {
    const badWinner = contracts.validateTifaOutput({
      hooks: [
        { label: "A", text: "A", score: 80, rationale: "r", isWinner: true },
        { label: "B", text: "B", score: 90, rationale: "r", isWinner: false },
        { label: "C", text: "C", score: 70, rationale: "r", isWinner: false },
      ],
      selectedHookLabel: "B", // mismatch with A!
      hypeScore: 80,
      estimatedDurationSec: 50,
      fullScript: "Naskah...",
    });
    assert.equal(badWinner.valid, false);

    const badDuration = contracts.validateTifaOutput({
      hooks: [
        { label: "A", text: "A", score: 80, rationale: "r", isWinner: true },
        { label: "B", text: "B", score: 70, rationale: "r", isWinner: false },
        { label: "C", text: "C", score: 60, rationale: "r", isWinner: false },
      ],
      selectedHookLabel: "A",
      hypeScore: 80,
      estimatedDurationSec: 20, // < 45!
      fullScript: "Naskah...",
    });
    assert.equal(badDuration.valid, false);
  });

  // --- D. ROHAN CONTRACT TESTS ---

  await test("9. Rohan prompt builder & output validator (scene 1-3 detik)", async () => {
    const input = {
      channelDna: DISTRIKLOL_DNA,
      finalScript: "Di distrik ini, Kiko cuma mau beli es batu...",
      availableAssets: {
        characters: ["Kiko", "Bara", "Pak Kumis"],
        propsOrLocations: ["Warung", "Trotoar"],
      },
    };
    assert.equal(contracts.validateRohanInput(input).valid, true);

    const prompt = contracts.buildRohanPrompt(input);
    assert.match(prompt.userPrompt, /Kiko, Bara, Pak Kumis/);

    const validOutput = {
      scenes: [
        {
          timeRange: "00:00-00:02",
          durationSec: 2,
          location: "Trotoar Distrik",
          character: "Kiko",
          expressionOrPose: "Senyum pede",
          camera: "Medium Shot",
          highlightText: "BELI ES BATU",
        },
        {
          timeRange: "00:02-00:05",
          durationSec: 3,
          location: "Warung Pak Kumis",
          character: "Pak Kumis",
          expressionOrPose: "Datar menyerahkan bata",
          camera: "Close-Up",
          highlightText: "BATU BATA?!",
        },
        {
          timeRange: "00:05-00:07",
          durationSec: 2,
          location: "Warung Pak Kumis",
          character: "Kiko",
          expressionOrPose: "Kaget melotot",
          camera: "Quick Zoom-In",
          highlightText: "SALAH BELI!",
        },
      ],
    };

    const validated = contracts.validateRohanOutput(validOutput);
    assert.equal(validated.valid, true);
    assert.equal(validated.value.scenes.length, 3);
  });

  await test("10. Rohan menolak durasi scene >3s atau jumlah scene <3", async () => {
    const badDur = contracts.validateRohanOutput({
      scenes: [1, 2, 3].map((i) => ({
        timeRange: `00:0${i}-00:0${i + 5}`,
        durationSec: 5, // > 3s!
        location: "Warung",
        character: "Kiko",
        expressionOrPose: "Datar",
        camera: "Wide",
        highlightText: "HALO",
      })),
    });
    assert.equal(badDur.valid, false);

    const tooShort = contracts.validateRohanOutput({ scenes: [] });
    assert.equal(tooShort.valid, false);
  });

  // --- E. EVELYN CONTRACT TESTS ---

  await test("11. Evelyn prompt builder, output validator (4 platform), & serializer ke captions_json", async () => {
    const input = {
      channelDna: LUNAVAULT_DNA,
      finalScript: "Berkas dibuka...",
      episodeInfo: {
        episodeCode: "BERKAS #001",
        episodeTitle: "Sinyal Radio 1977",
        durationSec: 54,
      },
    };
    assert.equal(contracts.validateEvelynInput(input).valid, true);

    const prompt = contracts.buildEvelynPrompt(input);
    assert.match(prompt.userPrompt, /BERKAS #001/);

    const validOutput = {
      youtubeShorts: {
        seoTitle: "Sinyal Radio 1977 yang Belum Terpecahkan | BERKAS #001",
        caption: "72 detik yang membuat dunia sains terdiam.",
        hashtags: ["#shorts", "#misteri", "lunavault"],
      },
      tiktok: {
        caption: "Menurutmu ini kebetulan atau bukan?",
        hashtags: ["#fyp", "#konspirasi"],
      },
      instagramReels: {
        caption: "Arsip 1977 kembali dibuka.",
        hashtags: ["#reels", "#misteri"],
      },
      facebookReels: {
        caption: "Simak misteri sinyal 72 detik di BERKAS #001.",
        hashtags: ["#fbreels", "#sejarah"],
      },
    };

    const validated = contracts.validateEvelynOutput(validOutput);
    assert.equal(validated.valid, true);
    assert.deepEqual(validated.value.youtubeShorts.hashtags, [
      "#shorts",
      "#misteri",
      "#lunavault",
    ]);

    const serialized = contracts.toSerializedPlatformCaptions(validated.value);
    assert.equal(serialized.length, 4);
    assert.equal(serialized[0].platform, "YouTube Shorts");
    assert.equal(serialized[0].title, validOutput.youtubeShorts.seoTitle);
    assert.equal(serialized[1].platform, "TikTok");
    assert.equal(serialized[2].platform, "Instagram Reels");
    assert.equal(serialized[3].platform, "Facebook Reels");
  });

  await test("12. Evelyn menolak output yang kehilangan platform atau seoTitle YT Shorts", async () => {
    const missingFb = contracts.validateEvelynOutput({
      youtubeShorts: { seoTitle: "Judul", caption: "Cap", hashtags: ["#shorts"] },
      tiktok: { caption: "Cap", hashtags: ["#fyp"] },
      instagramReels: { caption: "Cap", hashtags: ["#reels"] },
    });
    assert.equal(missingFb.valid, false);

    const missingSeoTitle = contracts.validateEvelynOutput({
      youtubeShorts: { seoTitle: "   ", caption: "Cap", hashtags: ["#shorts"] },
      tiktok: { caption: "Cap", hashtags: ["#fyp"] },
      instagramReels: { caption: "Cap", hashtags: ["#reels"] },
      facebookReels: { caption: "Cap", hashtags: ["#fb"] },
    });
    assert.equal(missingSeoTitle.valid, false);
  });

  // --- F. ROUTER + CONTRACT COMPATIBILITY CHECK (OFFLINE MOCK FETCH) ---

  await test("13. Validator contract langsung kompatibel dengan generateStructuredJson<T>()", async () => {
    await withEnv(
      {
        GEMINI_API_KEY: "dummy-gemini-key",
        GROQ_API_KEY: undefined,
        OPENROUTER_API_KEY: undefined,
      },
      async () => {
        const prompt = contracts.buildEvelynPrompt({
          channelDna: DISTRIKLOL_DNA,
          finalScript: "Kiko beli es batu...",
          episodeInfo: { episodeCode: "EP #01", episodeTitle: "Es Batu" },
        });

        const mockFetch = async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          youtubeShorts: {
                            seoTitle: "Kiko Salah Beli Es Batu!",
                            caption: "Komedi absurd distrik.",
                            hashtags: ["#shorts", "#komedi"],
                          },
                          tiktok: { caption: "Wkwk Kiko apes lagi", hashtags: ["#fyp"] },
                          instagramReels: { caption: "Distrik hari ini", hashtags: ["#reels"] },
                          facebookReels: { caption: "Tonton sampai plot twist", hashtags: ["#fbreels"] },
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );

        const routerRes = await generateStructuredJson({
          ...prompt,
          validate: contracts.validateEvelynOutput,
          fetchImpl: mockFetch,
        });

        assert.equal(routerRes.ok, true);
        assert.equal(routerRes.metadata.providerUsed, "gemini");
        assert.equal(routerRes.data.youtubeShorts.seoTitle, "Kiko Salah Beli Es Batu!");
      }
    );
  });

  // --- G. PHASE 1D.3.2.1 CONTRACT VALIDATOR HARDENING TESTS (14 - 19) ---

  await test("14. Rohan timeRange: menolak format salah, waktu terbalik, dan durasi tidak konsisten", async () => {
    const baseScene = (overrides = {}) => ({
      timeRange: "00:00-00:02",
      durationSec: 2,
      location: "Warung",
      character: "Kiko",
      expressionOrPose: "Datar",
      camera: "Medium",
      highlightText: "HALO",
      ...overrides,
    });

    // Invalid format (missing leading zero / non-MM:SS)
    assert.equal(
      contracts.validateRohanOutput({
        scenes: [baseScene({ timeRange: "0:00-0:02" }), baseScene(), baseScene()],
      }).valid,
      false
    );

    // Invalid seconds (>= 60)
    assert.equal(
      contracts.validateRohanOutput({
        scenes: [baseScene({ timeRange: "00:59-00:61" }), baseScene(), baseScene()],
      }).valid,
      false
    );

    // Reversed / zero-length timeRange
    assert.equal(
      contracts.validateRohanOutput({
        scenes: [baseScene({ timeRange: "00:05-00:02" }), baseScene(), baseScene()],
      }).valid,
      false
    );
    assert.equal(
      contracts.validateRohanOutput({
        scenes: [baseScene({ timeRange: "00:02-00:02" }), baseScene(), baseScene()],
      }).valid,
      false
    );

    // Inconsistent durationSec vs timeRange (diff=5 vs durationSec=2 -> |5-2| = 3 > 0.5)
    assert.equal(
      contracts.validateRohanOutput({
        scenes: [
          baseScene({ timeRange: "00:00-00:05", durationSec: 2 }),
          baseScene(),
          baseScene(),
        ],
      }).valid,
      false
    );

    // Half-second rounding tolerance (diff=2 vs durationSec=2.5 -> |2-2.5| = 0.5 <= 0.5) passes cleanly
    assert.equal(
      contracts.validateRohanOutput({
        scenes: [
          baseScene({ timeRange: "00:00-00:02", durationSec: 2.5 }),
          baseScene({ timeRange: "00:02-00:05", durationSec: 3 }),
          baseScene({ timeRange: "00:05-00:07", durationSec: 2 }),
        ],
      }).valid,
      true
    );
  });

  await test("15. Rohan allowedCharacters: karakter valid (case/spasi-insensitive), karakter tak dikenal, & daftar kosong", async () => {
    const scenes = [
      {
        timeRange: "00:00-00:02",
        durationSec: 2,
        location: "Warung",
        character: "  kiko ",
        expressionOrPose: "Senyum",
        camera: "Medium",
        highlightText: "KIKO",
      },
      {
        timeRange: "00:02-00:05",
        durationSec: 3,
        location: "Warung",
        character: "PAK   KUMIS",
        expressionOrPose: "Datar",
        camera: "Close-Up",
        highlightText: "PAK KUMIS",
      },
      {
        timeRange: "00:05-00:07",
        durationSec: 2,
        location: "Trotoar",
        character: "Bara",
        expressionOrPose: "Santai",
        camera: "Wide",
        highlightText: "BARA",
      },
    ];

    // Valid with case/spacing differences
    assert.equal(
      contracts.validateRohanOutput(
        { scenes },
        { allowedCharacters: ["Kiko", "Bara", "Pak Kumis"] }
      ).valid,
      true
    );

    // Unknown character rejected
    assert.equal(
      contracts.validateRohanOutput(
        {
          scenes: [
            scenes[0],
            scenes[1],
            { ...scenes[2], character: "Karakter Halusinasi" },
          ],
        },
        { allowedCharacters: ["Kiko", "Bara", "Pak Kumis"] }
      ).valid,
      false
    );

    // Explicitly empty allowedCharacters rejected
    assert.equal(
      contracts.validateRohanOutput({ scenes }, { allowedCharacters: [] }).valid,
      false
    );

    // Omitted allowedCharacters preserves backward compatibility
    assert.equal(contracts.validateRohanOutput({ scenes }).valid, true);
  });

  await test("16. Nolan hasProvidedSource: false menolak sumber karangan, true mengizinkan, undefined kompatibel", async () => {
    const makeIdea = (idx, sourceReference) => ({
      title: `Ide Unik Nomor ${idx}`,
      summary: "Ringkasan ide.",
      sourceReference,
      relevanceReason: "Relevan dengan DNA channel.",
      duplicateCheck: {
        normalizedTitle: `ide unik nomor ${idx}`,
        isPotentialDuplicate: false,
        matchedExistingTitle: null,
        duplicateReason: null,
      },
    });

    const withInventedSource = {
      ideas: [
        makeIdea(1, "https://sumber-karangan.example.com"),
        makeIdea(2, null),
        makeIdea(3, null),
      ],
    };
    const withNullSources = {
      ideas: [makeIdea(1, null), makeIdea(2, null), makeIdea(3, null)],
    };

    // hasProvidedSource: false -> rejects non-null sourceReference (no silent mutation!)
    assert.equal(
      contracts.validateNolanOutput(withInventedSource, {
        hasProvidedSource: false,
      }).valid,
      false
    );
    assert.equal(
      contracts.validateNolanOutput(withNullSources, {
        hasProvidedSource: false,
      }).valid,
      true
    );

    // hasProvidedSource: true -> permits valid sourceReference
    const allowedWithSource = contracts.validateNolanOutput(withInventedSource, {
      hasProvidedSource: true,
    });
    assert.equal(allowedWithSource.valid, true);
    assert.equal(
      allowedWithSource.value.ideas[0].sourceReference,
      "https://sumber-karangan.example.com"
    );

    // undefined (legacy call) -> backward compatible
    assert.equal(contracts.validateNolanOutput(withInventedSource).valid, true);
  });

  await test("17. Tifa targetDurationSec: default 45-60s, custom bounds dipatuhi di prompt & validator, bounds invalid ditolak", async () => {
    const makeTifaPayload = (estimatedDurationSec) => ({
      hooks: [
        { label: "A", text: "Hook A", score: 85, rationale: "Kuat", isWinner: true },
        { label: "B", text: "Hook B", score: 75, rationale: "Lumayan", isWinner: false },
        { label: "C", text: "Hook C", score: 70, rationale: "Standar", isWinner: false },
      ],
      selectedHookLabel: "A",
      hypeScore: 88,
      estimatedDurationSec,
      fullScript: "Naskah lengkap Bahasa Indonesia...",
    });

    // Default omitted -> enforces PRD 45-60s
    assert.equal(contracts.validateTifaOutput(makeTifaPayload(50)).valid, true);
    assert.equal(contracts.validateTifaOutput(makeTifaPayload(35)).valid, false);

    // Explicit custom targetDurationSec (30-40s) -> prompt & validator agree
    const customInput = {
      channelDna: DISTRIKLOL_DNA,
      selectedIdea: { title: "Ide Cepat", summary: "Komedi kilat." },
      targetDurationSec: { min: 30, max: 40 },
    };
    assert.equal(contracts.validateTifaInput(customInput).valid, true);
    const customPrompt = contracts.buildTifaPrompt(customInput);
    assert.match(customPrompt.systemPrompt, /30–40 detik/);
    assert.match(customPrompt.userPrompt, /30–40 detik/);

    assert.equal(
      contracts.validateTifaOutput(makeTifaPayload(35), {
        targetDurationSec: { min: 30, max: 40 },
      }).valid,
      true
    );
    assert.equal(
      contracts.validateTifaOutput(makeTifaPayload(50), {
        targetDurationSec: { min: 30, max: 40 },
      }).valid,
      false
    );

    // Invalid bounds (min > max or out of 15-180s) rejected in both input & output validators
    assert.equal(
      contracts.validateTifaInput({
        ...customInput,
        targetDurationSec: { min: 70, max: 40 },
      }).valid,
      false
    );
    assert.equal(
      contracts.validateTifaOutput(makeTifaPayload(50), {
        targetDurationSec: { min: 70, max: 40 },
      }).valid,
      false
    );
  });

  // --- H. PHASE 3.9 STEP 4C: ROHAN cameraPlan PROMPT & SOFT SANITIZATION TESTS (18 - 19) ---

  await test("18. Rohan prompt isolation: Distriklol menerima panduan cameraPlan; LunaVault identik baseline", async () => {
    const distrikPrompt = contracts.buildRohanPrompt({
      channelDna: DISTRIKLOL_DNA,
      finalScript: "Kiko kaget melihat tagihan parkir warung Pak Kumis.",
      availableAssets: {
        characters: ["Kiko", "Bara", "Pak Kumis"],
        propsOrLocations: ["Warung Pak Kumis", "Trotoar Distrik"],
      },
    });
    assert.match(distrikPrompt.systemPrompt, /cameraPlan/);
    assert.match(distrikPrompt.systemPrompt, /snap_zoom_in/);
    assert.match(distrikPrompt.systemPrompt, /reaction_shake/);
    assert.match(distrikPrompt.systemPrompt, /off_center_left/);
    assert.match(distrikPrompt.systemPrompt, /Option C\+/);
    assert.match(distrikPrompt.systemPrompt, /maksimal 2/i);
    assert.match(distrikPrompt.systemPrompt, /OPSIONAL/i);

    const lunaPrompt = contracts.buildRohanPrompt({
      channelDna: LUNAVAULT_DNA,
      finalScript: "Berkas rahasia tahun 1974 dibuka kembali oleh Sang Arsiparis.",
      availableAssets: {
        characters: ["Sang Arsiparis"],
        propsOrLocations: ["Papan Arsip Gelap"],
      },
    });
    assert.ok(!lunaPrompt.systemPrompt.includes("cameraPlan"));
    assert.ok(!lunaPrompt.systemPrompt.includes("snap_zoom_in"));
    assert.ok(!lunaPrompt.systemPrompt.includes("reaction_shake"));
    assert.ok(!lunaPrompt.systemPrompt.includes("subBeats"));
    assert.ok(!lunaPrompt.systemPrompt.includes("Option C+"));

    const expectedLunaSystemBaseline = [
      "Kamu adalah Rohan, Sutradara Visual di studio CurioHouse.",
      "Tugasmu memecah naskah final menjadi storyboard JSON yang dinamis dengan pergantian adegan cepat (hard cut 1–3 detik per scene) untuk video vertikal 9:16.",
      "ATURAN KETAT:",
      "1. Gunakan hanya karakter dan aset yang tersedia pada daftar aset & Channel DNA.",
      "2. Setiap scene berdurasi antara 1 hingga 3 detik (`durationSec`: 1–3) dengan `timeRange` berurutan.",
      "3. Balas HANYA dengan objek JSON valid sesuai skema berikut:",
      `{`,
      `  "scenes": [`,
      `    {`,
      `      "timeRange": "00:00-00:02",`,
      `      "durationSec": 2,`,
      `      "location": "string (setting/latar)",`,
      `      "character": "string (nama karakter dari aset)",`,
      `      "expressionOrPose": "string (ekspresi atau pose spesifik)",`,
      `      "camera": "string (misal: Close-Up, Medium Shot, Slow Zoom-In)",`,
      `      "highlightText": "string (1–3 kata subtitle tebal)"`,
      `    }`,
      `  ]`,
      `}`,
    ].join("\n");
    assert.equal(lunaPrompt.systemPrompt, expectedLunaSystemBaseline);
  });

  await test("19. Rohan validator: soft sanitization cameraPlan Distriklol, malformed non-blocking, & LunaVault strip", async () => {
    const baseScenes = () => [
      {
        timeRange: "00:00-00:02",
        durationSec: 2,
        location: "Halaman depan rumah Kiko",
        character: "Kiko",
        expressionOrPose: "kaget_melotot",
        camera: "Snap Zoom",
        highlightText: "LOH KOK?!",
      },
      {
        timeRange: "00:02-00:05",
        durationSec: 3,
        location: "Trotoar Distrik",
        character: "Bara",
        expressionOrPose: "datar",
        camera: "Off Center Left",
        highlightText: "BAYAR PARKIR",
      },
      {
        timeRange: "00:05-00:07",
        durationSec: 2,
        location: "Warung Pak Kumis",
        character: "Pak Kumis",
        expressionOrPose: "senyum_pede",
        camera: "Wide Shot",
        highlightText: "ATURAN BARU",
      },
    ];

    // 1. Legacy storyboard without cameraPlan remains valid without cameraPlan keys
    const legacyRes = contracts.validateRohanOutput(
      { scenes: baseScenes() },
      { allowedCharacters: ["Kiko", "Bara", "Pak Kumis"], channelSlug: "distriklol" }
    );
    assert.equal(legacyRes.valid, true);
    for (const s of legacyRes.value.scenes) {
      assert.equal("cameraPlan" in s, false);
    }

    // 2. Valid full cameraPlan + mixed sanitization + malformed roots do NOT reject storyboard
    const richScenes = baseScenes();
    richScenes[0].cameraPlan = {
      preset: "snap_zoom_in",
      shotType: "reaction",
      target: "character_face",
      movementDurationSec: 0.45,
      easing: "snap_out",
      holdRatio: 0.72,
      characterFraming: "center",
      transition: "punch_cut",
      subBeats: [
        { atProgress: 0.4, preset: "reaction_shake", durationSec: 0.35 },
        { atProgress: 0.8, preset: "close_up", durationSec: 10 },
      ],
    };
    richScenes[1].cameraPlan = {
      preset: "invalid_orbit",
      shotType: "medium",
      target: "invalid_target",
      easing: "bounce_extreme",
      characterFraming: "left",
      transition: "star_wipe",
      unknownField: "must_be_dropped",
      movementDurationSec: 15, // > 10 -> dropped
      holdRatio: 1.5, // clamped -> 1
      subBeats: [
        "corrupt-entry",
        { atProgress: -0.3, preset: "pan_left", durationSec: -2, extra: true },
        { atProgress: Number.NaN, preset: "close_up" },
        { atProgress: true, preset: "close_up" },
        { atProgress: 1.4, preset: "snap_zoom_in", durationSec: 0.5 },
        { atProgress: 0.9, preset: "wide_shot", durationSec: 0.4 }, // 3rd valid -> dropped (max 2)
      ],
    };
    richScenes[2].cameraPlan = ["invalid-array-root"];

    const distrikRes = contracts.validateRohanOutput(
      { scenes: richScenes },
      { allowedCharacters: ["Kiko", "Bara", "Pak Kumis"], channelSlug: "distriklol" }
    );
    assert.equal(distrikRes.valid, true);
    assert.deepEqual(distrikRes.value.scenes[0].cameraPlan, richScenes[0].cameraPlan);
    assert.deepEqual(distrikRes.value.scenes[1].cameraPlan, {
      shotType: "medium",
      characterFraming: "left",
      holdRatio: 1,
      subBeats: [
        { atProgress: 0, preset: "pan_left" },
        { atProgress: 1, preset: "snap_zoom_in", durationSec: 0.5 },
      ],
    });
    assert.equal("cameraPlan" in distrikRes.value.scenes[2], false);

    // 3. Direct sanitizer checks for invalid roots, booleans, NaN, Infinity, zero/neg/over-10, and empty result
    for (const badRoot of [null, undefined, "static", 123, true, false, []]) {
      assert.equal(contracts.sanitizeRohanCameraPlan(badRoot), undefined);
    }
    assert.equal(
      contracts.sanitizeRohanCameraPlan({
        preset: "unknown",
        movementDurationSec: 0,
        holdRatio: Number.NaN,
        extra: "ignored",
        subBeats: [{ atProgress: Number.POSITIVE_INFINITY, preset: "close_up" }],
      }),
      undefined
    );
    assert.deepEqual(
      contracts.sanitizeRohanCameraPlan({
        preset: "medium_shot",
        movementDurationSec: true,
        holdRatio: -0.5,
      }),
      { preset: "medium_shot", holdRatio: 0 }
    );
    assert.deepEqual(
      contracts.sanitizeRohanCameraPlan({
        preset: "wide_shot",
        movementDurationSec: Number.NEGATIVE_INFINITY,
        holdRatio: false,
      }),
      { preset: "wide_shot" }
    );

    // 4. LunaVault strips injected cameraPlan completely while keeping storyboard valid
    const lunaScenes = baseScenes().map((s) => ({
      ...s,
      character: "Sang Arsiparis",
      cameraPlan: { preset: "snap_zoom_in", easing: "snap_out", holdRatio: 0.7 },
    }));
    const lunaRes = contracts.validateRohanOutput(
      { scenes: lunaScenes },
      { allowedCharacters: ["Sang Arsiparis"], channelSlug: "lunavault" }
    );
    assert.equal(lunaRes.valid, true);
    for (const s of lunaRes.value.scenes) {
      assert.equal("cameraPlan" in s, false);
    }
  });

  await test("24. Increment 3.6I-A: Rohan visibleActors contract (Distriklol allowlist, aliases, dedupe, [], invalid reject, LunaVault isolation)", async () => {
    // 1. Prompt isolation: Distriklol mentions visibleActors; LunaVault does NOT
    const distPrompt = contracts.buildRohanPrompt({
      channelDna: DISTRIKLOL_DNA,
      finalScript: "Kiko berdiri di depan pos satpam bersama Pak Kumis dan Bara.",
      availableAssets: { characters: ["Kiko", "Bara", "Pak Kumis"] },
    });
    assert.match(distPrompt.systemPrompt, /visibleActors/);

    const lunaPrompt = contracts.buildRohanPrompt({
      channelDna: LUNAVAULT_DNA,
      finalScript: "Berkas rahasia dibuka di ruang arsip gelap.",
      availableAssets: { characters: ["Sang Arsiparis"] },
    });
    assert.doesNotMatch(lunaPrompt.systemPrompt, /visibleActors/);

    const makeBaseScenes = () => [
      {
        timeRange: "00:00-00:02",
        durationSec: 2,
        location: "Pos Satpam",
        character: "Kiko",
        expressionOrPose: "Datar",
        camera: "Medium Shot",
        highlightText: "STOP",
      },
      {
        timeRange: "00:02-00:04",
        durationSec: 2,
        location: "Pos Satpam",
        character: "Pak Kumis",
        expressionOrPose: "Tegas",
        camera: "Medium Shot",
        highlightText: "PORTAL",
      },
      {
        timeRange: "00:04-00:06",
        durationSec: 2,
        location: "Pos Satpam",
        character: "Bara",
        expressionOrPose: "Santai",
        camera: "Wide Shot",
        highlightText: "GALON",
      },
    ];

    // 2. Valid visibleActors with aliases, deduplication (order preserved), explicit [], and omitted field
    const scenesValid = makeBaseScenes();
    scenesValid[0].visibleActors = ["Pak Kumis", "Kiko", "pak-kumis", "BARA", "kiko"];
    scenesValid[1].visibleActors = [];
    // scenesValid[2] intentionally omits visibleActors (legacy backward compat)

    const okRes = contracts.validateRohanOutput(
      { scenes: scenesValid },
      { allowedCharacters: ["Kiko", "Bara", "Pak Kumis"], channelSlug: "distriklol" }
    );
    assert.equal(okRes.valid, true);
    assert.deepEqual(okRes.value.scenes[0].visibleActors, ["pak_kumis", "kiko", "bara"]);
    assert.deepEqual(okRes.value.scenes[1].visibleActors, []);
    assert.equal("visibleActors" in okRes.value.scenes[2], false);

    // 3. Unknown / narrator / malformed visibleActors MUST fail validation (never silently fall back)
    for (const badVisible of [
      ["narrator"],
      ["unknown_npc"],
      ["kiko", "sang arsiparis"],
      ["kiko dan pak kumis"],
      [123],
      "kiko",
      null,
    ]) {
      const badScenes = makeBaseScenes();
      badScenes[0].visibleActors = badVisible;
      const badRes = contracts.validateRohanOutput(
        { scenes: badScenes },
        { allowedCharacters: ["Kiko", "Bara", "Pak Kumis"], channelSlug: "distriklol" }
      );
      assert.equal(
        badRes.valid,
        false,
        `Expected invalid visibleActors to fail: ${JSON.stringify(badVisible)}`
      );
    }

    // 4. LunaVault isolation: never emits visibleActors
    const lunaScenes = makeBaseScenes().map((s) => ({
      ...s,
      character: "Sang Arsiparis",
      visibleActors: ["kiko", "bara"],
    }));
    const lunaRes = contracts.validateRohanOutput(
      { scenes: lunaScenes },
      { allowedCharacters: ["Sang Arsiparis"], channelSlug: "lunavault" }
    );
    assert.equal(lunaRes.valid, true);
    for (const s of lunaRes.value.scenes) {
      assert.equal("visibleActors" in s, false);
    }
  });

  await test("25. Increment 3.6M-B: Tifa structured dialogueTurns (Distriklol speakers, narrator, order, consistency, rejections, legacy, LunaVault isolation)", async () => {
    const baseHooks = [
      { label: "A", text: "Hook A", score: 75, rationale: "ok", isWinner: false },
      { label: "B", text: "Hook B", score: 92, rationale: "terkuat", isWinner: true },
      { label: "C", text: "Hook C", score: 80, rationale: "bagus", isWinner: false },
    ];

    // 1. Prompt isolation: Distriklol requests dialogueTurns; LunaVault unchanged
    const distPrompt = contracts.buildTifaPrompt({
      channelDna: DISTRIKLOL_DNA,
      selectedIdea: { title: "Portal Komplek", summary: "Satpam nanya alasan hidup", sourceReference: null },
    });
    assert.match(distPrompt.systemPrompt, /dialogueTurns/);
    assert.match(distPrompt.systemPrompt, /pak_kumis/);
    assert.match(distPrompt.systemPrompt, /narrator/);

    const lunaPrompt = contracts.buildTifaPrompt({
      channelDna: LUNAVAULT_DNA,
      selectedIdea: { title: "Arsip 1977", summary: "Sinyal radio misterius", sourceReference: null },
    });
    assert.doesNotMatch(lunaPrompt.systemPrompt, /dialogueTurns/);

    // 2. Mixed character (Kiko, Pak Kumis, Bara) + narrator in exact order, tolerant of punctuation/whitespace
    const fullScript =
      "Di distrik ini, beli galon saja butuh alasan hidup.\n" +
      "Pak Kumis: Stop! Sebelum portal dibuka, sebutkan alasan hidup lo!\n" +
      "Kiko: Saya cuma mau beli galon, Pak.\n" +
      "Bara: Santai aja, ini prosedur standar komplek.";
    const validMixed = contracts.validateTifaOutput(
      {
        hooks: baseHooks,
        selectedHookLabel: "B",
        hypeScore: 88,
        estimatedDurationSec: 52,
        fullScript,
        dialogueTurns: [
          { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
          { speaker: "Pak Kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
          { speaker: "kiko", text: "Saya cuma mau beli galon Pak." },
          { speaker: "BARA", text: "Santai aja ini prosedur standar komplek." },
        ],
      },
      { channelSlug: "distriklol" }
    );
    assert.equal(validMixed.valid, true);
    assert.deepEqual(validMixed.value.dialogueTurns, [
      { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
      { speaker: "pak_kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
      { speaker: "kiko", text: "Saya cuma mau beli galon Pak." },
      { speaker: "bara", text: "Santai aja ini prosedur standar komplek." },
    ]);

    // 3. Reject unknown speaker, empty speaker, empty text, empty array, non-array
    const badTurnPayloads = [
      [{ speaker: "unknown_npc", text: "Halo semua" }],
      [{ speaker: "kiko dan bara", text: "Halo semua" }],
      [{ speaker: "", text: "Halo semua" }],
      [{ speaker: "kiko", text: "   " }],
      [],
      "not-an-array",
    ];
    for (const badTurns of badTurnPayloads) {
      const res = contracts.validateTifaOutput(
        {
          hooks: baseHooks,
          selectedHookLabel: "B",
          hypeScore: 85,
          estimatedDurationSec: 50,
          fullScript: "Halo semua",
          dialogueTurns: badTurns,
        },
        { channelSlug: "distriklol" }
      );
      assert.equal(res.valid, false, `Expected invalid dialogueTurns to fail: ${JSON.stringify(badTurns)}`);
    }

    // 4. Reject dialogueTurns inconsistent with fullScript or reversed order
    const inconsistentRes = contracts.validateTifaOutput(
      {
        hooks: baseHooks,
        selectedHookLabel: "B",
        hypeScore: 85,
        estimatedDurationSec: 50,
        fullScript,
        dialogueTurns: [
          { speaker: "kiko", text: "Kalimat ini sama sekali tidak ada di naskah utama." },
          { speaker: "bara", text: "Konten karangan lain yang tidak cocok." },
        ],
      },
      { channelSlug: "distriklol" }
    );
    assert.equal(inconsistentRes.valid, false);

    const reversedOrderRes = contracts.validateTifaOutput(
      {
        hooks: baseHooks,
        selectedHookLabel: "B",
        hypeScore: 85,
        estimatedDurationSec: 50,
        fullScript,
        dialogueTurns: [
          { speaker: "bara", text: "Santai aja ini prosedur standar komplek." },
          { speaker: "kiko", text: "Saya cuma mau beli galon Pak." },
          { speaker: "pak_kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
          { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        ],
      },
      { channelSlug: "distriklol" }
    );
    assert.equal(reversedOrderRes.valid, false);

    // 5. Legacy output without dialogueTurns remains valid and omits key
    const legacyRes = contracts.validateTifaOutput(
      {
        hooks: baseHooks,
        selectedHookLabel: "B",
        hypeScore: 85,
        estimatedDurationSec: 50,
        fullScript,
      },
      { channelSlug: "distriklol" }
    );
    assert.equal(legacyRes.valid, true);
    assert.equal("dialogueTurns" in legacyRes.value, false);

    // 6. LunaVault isolation: strips/ignores injected dialogueTurns completely
    const lunaRes = contracts.validateTifaOutput(
      {
        hooks: baseHooks,
        selectedHookLabel: "B",
        hypeScore: 89,
        estimatedDurationSec: 55,
        fullScript: "Berkas rahasia dibuka malam ini.",
        dialogueTurns: [{ speaker: "kiko", text: "Berkas rahasia dibuka malam ini." }],
      },
      { channelSlug: "lunavault" }
    );
    assert.equal(lunaRes.valid, true);
    assert.equal("dialogueTurns" in lunaRes.value, false);
  });

  await test("26. Increment 3.6M-B Fix: hardened dialogueTurns validator (all 10 primary + 7 additional edge cases)", async () => {
    const baseHooks = [
      { label: "A", text: "Hook A", score: 75, rationale: "ok", isWinner: false },
      { label: "B", text: "Hook B", score: 92, rationale: "terkuat", isWinner: true },
      { label: "C", text: "Hook C", score: 80, rationale: "bagus", isWinner: false },
    ];
    const check = (script, turns) =>
      contracts.validateTifaOutput(
        {
          hooks: baseHooks,
          selectedHookLabel: "B",
          hypeScore: 88,
          estimatedDurationSec: 52,
          fullScript: script,
          dialogueTurns: turns,
        },
        { channelSlug: "distriklol" }
      );

    const script4 =
      "Di distrik ini, beli galon saja butuh alasan hidup.\n" +
      "Pak Kumis: Stop! Sebelum portal dibuka, sebutkan alasan hidup lo!\n" +
      "Kiko: Saya cuma mau beli galon, Pak.\n" +
      "Bara: Santai aja, ini prosedur standar komplek.";

    // 1. All complete & ordered -> PASS
    assert.equal(
      check(script4, [
        { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        { speaker: "pak_kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
        { speaker: "kiko", text: "Saya cuma mau beli galon Pak." },
        { speaker: "bara", text: "Santai aja ini prosedur standar komplek." },
      ]).valid,
      true
    );

    // 2. 50% dialog missing -> REJECT
    assert.equal(
      check(script4, [
        { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        { speaker: "pak_kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
      ]).valid,
      false
    );

    // 3. One important dialog missing (Kiko turn dropped) -> REJECT
    assert.equal(
      check(script4, [
        { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        { speaker: "pak_kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
        { speaker: "bara", text: "Santai aja ini prosedur standar komplek." },
      ]).valid,
      false
    );

    // 4. Order changed (swap Pak Kumis & Kiko) -> REJECT
    assert.equal(
      check(script4, [
        { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        { speaker: "kiko", text: "Saya cuma mau beli galon Pak." },
        { speaker: "pak_kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
        { speaker: "bara", text: "Santai aja ini prosedur standar komplek." },
      ]).valid,
      false
    );

    // 5. Fabricated extra turn -> REJECT
    assert.equal(
      check(script4, [
        { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        { speaker: "pak_kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
        { speaker: "kiko", text: "Saya cuma mau beli galon Pak." },
        { speaker: "bara", text: "Santai aja ini prosedur standar komplek." },
        { speaker: "kiko", text: "Tambahan fiktif lima kata ekstra." },
      ]).valid,
      false
    );

    // 6. Unknown speaker -> REJECT
    assert.equal(
      check(script4, [
        { speaker: "alien", text: "Di distrik ini beli galon saja butuh alasan hidup." },
      ]).valid,
      false
    );

    // 7. Duplicate turn -> REJECT
    assert.equal(
      check(script4, [
        { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        { speaker: "pak_kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
        { speaker: "pak_kumis", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
        { speaker: "kiko", text: "Saya cuma mau beli galon Pak." },
        { speaker: "bara", text: "Santai aja ini prosedur standar komplek." },
      ]).valid,
      false
    );

    // 8. Whitespace & punctuation tolerance -> PASS
    assert.equal(
      check(script4, [
        { speaker: "narrator", text: "Di  distrik ini... beli galon saja, butuh alasan hidup!" },
        { speaker: "pak_kumis", text: "Stop, sebelum portal dibuka sebutkan alasan hidup lo?" },
        { speaker: "kiko", text: "Saya cuma mau beli galon... Pak!" },
        { speaker: "bara", text: "Santai aja; ini prosedur standar komplek" },
      ]).valid,
      true
    );

    // 9. Explicit speaker prefixes + bracket timestamps -> PASS when consistent
    const timedPrefixedScript =
      "[00:00-00:03] NARATOR: Di distrik ini, beli galon saja butuh alasan hidup.\n" +
      "[00:03-00:06] Hard-cut! PAK KUMIS: \"Stop! Sebelum portal dibuka, sebutkan alasan hidup lo!\"\n" +
      "[00:06-00:09] KIKO: \"Saya cuma mau beli galon, Pak.\"\n" +
      "[00:09-00:12] BARA: \"Santai aja, ini prosedur standar komplek.\"";
    assert.equal(
      check(timedPrefixedScript, [
        { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        { speaker: "pak_kumis", text: "Stop sebelum portal dibuka sebutkan alasan hidup lo." },
        { speaker: "kiko", text: "Saya cuma mau beli galon Pak." },
        { speaker: "bara", text: "Santai aja ini prosedur standar komplek." },
      ]).valid,
      true
    );

    // 10. Speaker conflicts with explicit prefix in script -> REJECT
    assert.equal(
      check(script4, [
        { speaker: "narrator", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        { speaker: "bara", text: "Stop! Sebelum portal dibuka sebutkan alasan hidup lo!" },
        { speaker: "kiko", text: "Saya cuma mau beli galon Pak." },
        { speaker: "pak_kumis", text: "Santai aja ini prosedur standar komplek." },
      ]).valid,
      false
    );

    // 11. Two turns with identical text but different speakers -> PASS when matching prefixes, REJECT when swapped
    const sameTextScript = "Kiko: Apa?\nPak Kumis: Apa?";
    assert.equal(
      check(sameTextScript, [
        { speaker: "kiko", text: "Apa?" },
        { speaker: "pak_kumis", text: "Apa?" },
      ]).valid,
      true
    );
    assert.equal(
      check(sameTextScript, [
        { speaker: "pak_kumis", text: "Apa?" },
        { speaker: "kiko", text: "Apa?" },
      ]).valid,
      false
    );

    // 12. Short 1-2 word dialogue -> PASS when exact, REJECT if fabricated
    assert.equal(
      check("Pak Kumis: Stop!\nKiko: Siap Pak.", [
        { speaker: "pak_kumis", text: "Stop!" },
        { speaker: "kiko", text: "Siap Pak." },
      ]).valid,
      true
    );
    assert.equal(
      check("Pak Kumis: Stop!\nKiko: Siap Pak.", [
        { speaker: "pak_kumis", text: "Jalan!" },
        { speaker: "kiko", text: "Siap Pak." },
      ]).valid,
      false
    );

    // 13. Repeated text in multiple parts of script -> PASS when all occurrences covered in order
    const repeatedScript =
      "Pak Kumis: Stop!\nKiko: Kenapa Pak?\nPak Kumis: Stop!";
    assert.equal(
      check(repeatedScript, [
        { speaker: "pak_kumis", text: "Stop!" },
        { speaker: "kiko", text: "Kenapa Pak?" },
        { speaker: "pak_kumis", text: "Stop!" },
      ]).valid,
      true
    );

    // 14. Narration containing character names mid-sentence -> PASS as narrator
    const narrationWithNames =
      "Kiko berjalan mendekati Pak Kumis yang menjaga portal bersama Bara.";
    assert.equal(
      check(narrationWithNames, [
        { speaker: "narrator", text: "Kiko berjalan mendekati Pak Kumis yang menjaga portal bersama Bara." },
      ]).valid,
      true
    );

    // 15. Script with timestamps but NO speaker prefixes -> PASS
    const timedNoPrefix =
      "[00:00-00:03] Portal komplek ini aneh banget.\n[00:03-00:06] Saya cuma mau beli galon.";
    assert.equal(
      check(timedNoPrefix, [
        { speaker: "narrator", text: "Portal komplek ini aneh banget." },
        { speaker: "kiko", text: "Saya cuma mau beli galon." },
      ]).valid,
      true
    );

    // 16. Script containing ONLY timestamps / editorial cues -> REJECT
    assert.equal(
      check("[00:00-00:02] Hard-cut!\n[00:02-00:04] Jump-cut!", [
        { speaker: "narrator", text: "Hard-cut!" },
      ]).valid,
      false
    );

    // 17. All text correct but speaker order swapped against explicit prefixes -> REJECT
    assert.equal(
      check(timedPrefixedScript, [
        { speaker: "kiko", text: "Di distrik ini beli galon saja butuh alasan hidup." },
        { speaker: "narrator", text: "Stop sebelum portal dibuka sebutkan alasan hidup lo." },
        { speaker: "bara", text: "Saya cuma mau beli galon Pak." },
        { speaker: "pak_kumis", text: "Santai aja ini prosedur standar komplek." },
      ]).valid,
      false
    );
  });

  const passed = results.filter((r) => r.ok).length;
  console.log(`\nSUMMARY: ${passed}/${results.length} readiness & contract unit tests passed.`);
}

run();
