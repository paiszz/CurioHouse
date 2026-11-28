/**
 * Phase 1D.3.1 — Unit Tests for CurioHouse 3-Tier AI Router & Rate Limiter
 *
 * Runs 100% offline with mock `fetch` and dummy API keys (zero internet requests,
 * zero real secrets, zero external test runner dependencies).
 *
 * Run from `web/`:
 *   node tests/ai-router.test.mjs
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

function loadTsModule(filePath) {
  const abs = path.resolve(filePath);
  if (moduleCache.has(abs)) return moduleCache.get(abs).exports;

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
  moduleCache.set(abs, mod);

  const localRequire = (specifier) => {
    if (specifier === "server-only") return {};
    if (specifier.startsWith("@/")) {
      const target = path.join(SRC_ROOT, `${specifier.slice(2)}.ts`);
      return loadTsModule(target);
    }
    return require(specifier);
  };

  const fn = new Function("require", "module", "exports", outputText);
  fn(localRequire, mod, mod.exports);
  return mod.exports;
}

const { generateStructuredJson } = loadTsModule(
  path.join(SRC_ROOT, "lib/ai/router.ts")
);
const { getAiEnvStatus } = loadTsModule(path.join(SRC_ROOT, "lib/ai/env.ts"));
const { createAiRateLimiter } = loadTsModule(
  path.join(SRC_ROOT, "lib/ai/rate-limit.ts")
);

const DUMMY_KEYS = {
  GEMINI_API_KEY: "dummy-gemini-secret-key-xyz-991",
  GROQ_API_KEY: "dummy-groq-secret-key-abc-992",
  OPENROUTER_API_KEY: "dummy-openrouter-secret-key-def-993",
};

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
      if (overrides[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = overrides[k];
      }
    }
  }

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of keys) {
        if (backup[k] === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = backup[k];
        }
      }
    });
}

function makeJsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function geminiSuccessResponse(text) {
  return makeJsonResponse(200, {
    candidates: [{ content: { parts: [{ text }] } }],
  });
}

function openAiSuccessResponse(text) {
  return makeJsonResponse(200, {
    choices: [{ message: { content: text } }],
  });
}

const sampleValidator = (parsed) => {
  if (
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    typeof parsed.title === "string" &&
    parsed.title.trim().length > 0
  ) {
    return { valid: true, value: { title: parsed.title.trim() } };
  }
  return { valid: false, reason: "Missing non-empty string title" };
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
  // 1. Gemini succeeds without fallback (+ verifies x-goog-api-key header & no key in URL)
  await test("1. Gemini berhasil tanpa fallback", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      let calledUrl = "";
      let calledHeaders = null;
      const mockFetch = async (url, init) => {
        calledUrl = String(url);
        calledHeaders = init?.headers ?? {};
        return geminiSuccessResponse(JSON.stringify({ title: "Ide Komedi Kiko" }));
      };

      const res = await generateStructuredJson({
        systemPrompt: "Balas JSON valid.",
        userPrompt: "Buat 1 judul ide.",
        validate: sampleValidator,
        fetchImpl: mockFetch,
      });

      assert.equal(res.ok, true);
      assert.deepEqual(res.data, { title: "Ide Komedi Kiko" });
      assert.equal(res.metadata.providerUsed, "gemini");
      assert.equal(res.metadata.fallbackUsed, false);
      assert.equal(res.metadata.attempts.length, 1);
      assert.ok(calledUrl.includes("generativelanguage.googleapis.com"));
      assert.ok(!calledUrl.includes(DUMMY_KEYS.GEMINI_API_KEY), "API key must NOT be in URL");
      assert.equal(calledHeaders["x-goog-api-key"], DUMMY_KEYS.GEMINI_API_KEY);
    });
  });

  // 2. Gemini 429 -> Groq succeeds
  await test("2. Gemini 429 -> Groq berhasil", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      const calls = [];
      const mockFetch = async (url) => {
        calls.push(String(url));
        if (String(url).includes("generativelanguage.googleapis.com")) {
          return makeJsonResponse(429, { error: "rate limit exceeded" });
        }
        if (String(url).includes("api.groq.com")) {
          return openAiSuccessResponse(JSON.stringify({ title: "Fallback Groq 429" }));
        }
        throw new Error("Unexpected provider call");
      };

      const res = await generateStructuredJson({
        systemPrompt: "Balas JSON.",
        userPrompt: "Uji 429.",
        validate: sampleValidator,
        fetchImpl: mockFetch,
      });

      assert.equal(res.ok, true);
      assert.equal(res.data.title, "Fallback Groq 429");
      assert.equal(res.metadata.providerUsed, "groq");
      assert.equal(res.metadata.fallbackUsed, true);
      assert.equal(res.metadata.attempts[0].reason, "rate_limit");
      assert.equal(res.metadata.attempts[0].statusCode, 429);
      assert.equal(calls.length, 2);
    });
  });

  // 3. Gemini 5xx -> Groq succeeds
  await test("3. Gemini 5xx -> Groq berhasil", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      const mockFetch = async (url) => {
        if (String(url).includes("generativelanguage.googleapis.com")) {
          return makeJsonResponse(503, { error: "service unavailable" });
        }
        return openAiSuccessResponse(JSON.stringify({ title: "Fallback Groq 503" }));
      };

      const res = await generateStructuredJson({
        systemPrompt: "Balas JSON.",
        userPrompt: "Uji 503.",
        validate: sampleValidator,
        fetchImpl: mockFetch,
      });

      assert.equal(res.ok, true);
      assert.equal(res.metadata.providerUsed, "groq");
      assert.equal(res.metadata.fallbackUsed, true);
      assert.equal(res.metadata.attempts[0].reason, "server_error");
      assert.equal(res.metadata.attempts[0].statusCode, 503);
    });
  });

  // 4. Gemini timeout -> Groq succeeds
  await test("4. Gemini timeout -> Groq berhasil", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      const mockFetch = async (url, init) => {
        if (String(url).includes("generativelanguage.googleapis.com")) {
          return new Promise((_, reject) => {
            init.signal.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        }
        return openAiSuccessResponse(JSON.stringify({ title: "Fallback Groq Timeout" }));
      };

      const res = await generateStructuredJson({
        systemPrompt: "Balas JSON.",
        userPrompt: "Uji timeout.",
        validate: sampleValidator,
        timeoutMs: 40,
        fetchImpl: mockFetch,
      });

      assert.equal(res.ok, true);
      assert.equal(res.metadata.providerUsed, "groq");
      assert.equal(res.metadata.fallbackUsed, true);
      assert.equal(res.metadata.attempts[0].reason, "timeout");
    });
  });

  // 5. Gemini and Groq fail -> OpenRouter succeeds (+ verifies OpenRouter headers)
  await test("5. Gemini dan Groq gagal -> OpenRouter berhasil", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      let openRouterHeaders = null;
      const mockFetch = async (url, init) => {
        if (String(url).includes("generativelanguage.googleapis.com")) {
          return makeJsonResponse(429, {});
        }
        if (String(url).includes("api.groq.com")) {
          return makeJsonResponse(502, {});
        }
        if (String(url).includes("openrouter.ai")) {
          openRouterHeaders = init?.headers ?? {};
          return openAiSuccessResponse(JSON.stringify({ title: "Fallback OpenRouter" }));
        }
        throw new Error("Unexpected URL");
      };

      const res = await generateStructuredJson({
        systemPrompt: "Balas JSON.",
        userPrompt: "Uji 3 tier.",
        validate: sampleValidator,
        fetchImpl: mockFetch,
      });

      assert.equal(res.ok, true);
      assert.equal(res.data.title, "Fallback OpenRouter");
      assert.equal(res.metadata.providerUsed, "openrouter");
      assert.equal(res.metadata.fallbackUsed, true);
      assert.equal(res.metadata.attempts.length, 3);
      assert.equal(openRouterHeaders["HTTP-Referer"], "https://curiohouse.ridwanfaiz.web.id");
      assert.equal(openRouterHeaders["X-Title"], "CurioHouse");
    });
  });

  // 6. Gemini API key missing -> directly tries Groq
  await test("6. API key Gemini tidak tersedia -> langsung mencoba Groq", async () => {
    await withEnv(
      {
        GEMINI_API_KEY: undefined,
        GROQ_API_KEY: DUMMY_KEYS.GROQ_API_KEY,
        OPENROUTER_API_KEY: DUMMY_KEYS.OPENROUTER_API_KEY,
      },
      async () => {
        const envStatus = getAiEnvStatus();
        assert.equal(envStatus.providers.gemini.configured, false);
        assert.equal(envStatus.providers.groq.configured, true);
        assert.equal(envStatus.configuredCount, 2);

        const calledUrls = [];
        const mockFetch = async (url) => {
          calledUrls.push(String(url));
          return openAiSuccessResponse(JSON.stringify({ title: "Langsung Groq" }));
        };

        const res = await generateStructuredJson({
          systemPrompt: "Balas JSON.",
          userPrompt: "Uji missing key.",
          validate: sampleValidator,
          fetchImpl: mockFetch,
        });

        assert.equal(res.ok, true);
        assert.equal(res.metadata.providerUsed, "groq");
        assert.equal(res.metadata.fallbackUsed, true);
        assert.equal(res.metadata.attempts[0].reason, "missing_api_key");
        assert.equal(calledUrls.length, 1);
        assert.ok(calledUrls[0].includes("api.groq.com"));
      }
    );
  });

  // 7. Invalid JSON response -> fallback
  await test("7. Respons JSON tidak valid -> fallback", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      const mockFetch = async (url) => {
        if (String(url).includes("generativelanguage.googleapis.com")) {
          return geminiSuccessResponse("Ini bukan JSON valid { rusak");
        }
        return openAiSuccessResponse("```json\n{\"title\":\"JSON Bersih Groq\"}\n```");
      };

      const res = await generateStructuredJson({
        systemPrompt: "Balas JSON.",
        userPrompt: "Uji invalid JSON.",
        validate: sampleValidator,
        fetchImpl: mockFetch,
      });

      assert.equal(res.ok, true);
      assert.equal(res.data.title, "JSON Bersih Groq");
      assert.equal(res.metadata.providerUsed, "groq");
      assert.equal(res.metadata.attempts[0].reason, "invalid_json");
    });
  });

  // 8. Valid JSON failing caller validator -> fallback
  await test("8. JSON valid tetapi tidak lolos validator -> fallback", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      const mockFetch = async (url) => {
        if (String(url).includes("generativelanguage.googleapis.com")) {
          return geminiSuccessResponse(JSON.stringify({ wrongField: 123 }));
        }
        return openAiSuccessResponse(JSON.stringify({ title: "Lolos Validator" }));
      };

      const res = await generateStructuredJson({
        systemPrompt: "Balas JSON.",
        userPrompt: "Uji validator.",
        validate: sampleValidator,
        fetchImpl: mockFetch,
      });

      assert.equal(res.ok, true);
      assert.equal(res.data.title, "Lolos Validator");
      assert.equal(res.metadata.providerUsed, "groq");
      assert.equal(res.metadata.attempts[0].reason, "validation_failed");
    });
  });

  // 9. All providers fail -> safe structured error
  await test("9. Semua provider gagal -> error aman", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      const mockFetch = async () => makeJsonResponse(500, { detail: "raw upstream stack" });

      const res = await generateStructuredJson({
        systemPrompt: "Balas JSON.",
        userPrompt: "Uji all fail.",
        validate: sampleValidator,
        fetchImpl: mockFetch,
      });

      assert.equal(res.ok, false);
      assert.equal(res.code, "ALL_PROVIDERS_FAILED");
      assert.equal(res.metadata.providerUsed, null);
      assert.equal(res.metadata.attempts.length, 3);
      assert.ok(!res.error.includes("raw upstream stack"));
    });
  });

  // 10. Secrets never appear in error messages or metadata
  await test("10. Secret tidak muncul dalam pesan error atau metadata", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      const mockFetch = async () => {
        throw new Error(
          `Network error exposing ${DUMMY_KEYS.GEMINI_API_KEY} ${DUMMY_KEYS.GROQ_API_KEY} ${DUMMY_KEYS.OPENROUTER_API_KEY}`
        );
      };

      const res = await generateStructuredJson({
        systemPrompt: "SUPER_SECRET_SYSTEM_PROMPT",
        userPrompt: "SUPER_SECRET_USER_PROMPT",
        validate: sampleValidator,
        fetchImpl: mockFetch,
      });

      const serialized = JSON.stringify(res);
      assert.equal(res.ok, false);
      assert.ok(!serialized.includes(DUMMY_KEYS.GEMINI_API_KEY));
      assert.ok(!serialized.includes(DUMMY_KEYS.GROQ_API_KEY));
      assert.ok(!serialized.includes(DUMMY_KEYS.OPENROUTER_API_KEY));
      assert.ok(!serialized.includes("SUPER_SECRET_SYSTEM_PROMPT"));
      assert.ok(!serialized.includes("SUPER_SECRET_USER_PROMPT"));
    });
  });

  // 11. Timeout truly aborts in-flight fetch signal
  await test("11. Timeout benar-benar membatalkan request (AbortSignal)", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      let abortedCount = 0;
      const mockFetch = async (_url, init) => {
        return new Promise((_, reject) => {
          init.signal.addEventListener("abort", () => {
            abortedCount += 1;
            const err = new Error("Aborted by timeout");
            err.name = "AbortError";
            reject(err);
          });
        });
      };

      const res = await generateStructuredJson({
        systemPrompt: "Balas JSON.",
        userPrompt: "Uji abort.",
        validate: sampleValidator,
        timeoutMs: 25,
        providers: ["gemini"],
        fetchImpl: mockFetch,
      });

      assert.equal(res.ok, false);
      assert.equal(abortedCount, 1, "AbortSignal listener must fire on timeout");
      assert.equal(res.metadata.attempts[0].reason, "timeout");
    });
  });

  // 12 & 13. Rate limiter allows within limit & rejects once exceeded
  await test("12. Rate limiter mengizinkan request sesuai batas", async () => {
    const limiter = createAiRateLimiter({ maxRequests: 3, windowMs: 60_000 });
    const t0 = 1_700_000_000_000;
    const r1 = limiter.consume("ceo-session:abc", t0);
    const r2 = limiter.consume("ceo-session:abc", t0 + 1000);
    const r3 = limiter.consume("ceo-session:abc", t0 + 2000);
    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 2);
    assert.equal(r2.allowed, true);
    assert.equal(r2.remaining, 1);
    assert.equal(r3.allowed, true);
    assert.equal(r3.remaining, 0);
  });

  await test("13. Rate limiter menolak request setelah batas tercapai", async () => {
    const limiter = createAiRateLimiter({ maxRequests: 2, windowMs: 60_000 });
    const t0 = 1_700_000_000_000;
    assert.equal(limiter.consume("ceo-session:xyz", t0).allowed, true);
    assert.equal(limiter.consume("ceo-session:xyz", t0 + 500).allowed, true);

    const blocked = limiter.consume("ceo-session:xyz", t0 + 1000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.ok(blocked.retryAfterSeconds >= 59);

    // Resets cleanly after window expires
    const afterWindow = limiter.consume("ceo-session:xyz", t0 + 60_001);
    assert.equal(afterWindow.allowed, true);

    // Empty actor key is rejected safely
    assert.equal(limiter.consume("   ", t0).allowed, false);
  });

  // 14. Zero external AI SDK dependencies in web/package.json
  await test("14. Tidak ada ketergantungan terhadap SDK AI eksternal", async () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(WEB_ROOT, "package.json"), "utf8")
    );
    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    };
    const forbidden = [
      "@google/genai",
      "@google/generative-ai",
      "groq-sdk",
      "openai",
      "@openrouter/sdk",
      "ai",
      "langchain",
    ];
    for (const dep of forbidden) {
      assert.equal(dep in allDeps, false, `Forbidden AI SDK found: ${dep}`);
    }
  });

  // Bonus 15. Internal caller input error does NOT fall back across providers
  await test("15. Kesalahan input internal tidak memicu fallback ke provider lain", async () => {
    await withEnv(DUMMY_KEYS, async () => {
      let fetchCalled = false;
      const res = await generateStructuredJson({
        systemPrompt: "   ",
        userPrompt: "Halo",
        validate: sampleValidator,
        fetchImpl: async () => {
          fetchCalled = true;
          return geminiSuccessResponse("{}");
        },
      });
      assert.equal(res.ok, false);
      assert.equal(res.code, "INVALID_ROUTER_INPUT");
      assert.equal(fetchCalled, false);
      assert.equal(res.metadata.attempts.length, 0);
    });
  });

  const passed = results.filter((r) => r.ok).length;
  console.log(`\nSUMMARY: ${passed}/${results.length} unit tests passed.`);
}

run();
