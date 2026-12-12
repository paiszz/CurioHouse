/**
 * Milestone 3.5C Step 1 — Offline Unit & Boundary Tests for:
 * - `web/src/lib/worker-auth.ts` (constant-time WORKER_API_TOKEN verification & helpers)
 * - `web/src/proxy.ts` (strict Worker Bearer vs CEO Cookie route separation)
 * - `web/src/lib/supabase/types.ts` (Migration 006 tables, columns, and RPC types via tsc)
 *
 * 100% offline: zero real secrets, zero network calls, zero DB mutations.
 *
 * Run from `web/`:
 *   node tests/worker-auth-and-proxy.test.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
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

class MockNextResponse {
  constructor(body, init = {}) {
    this.status = init.status ?? 200;
    this.headers = new Headers(init.headers ?? {});
    this._body = body;
    this.kind = init.kind ?? "json";
    this.redirectUrl = init.redirectUrl ?? null;
  }

  async json() {
    return this._body;
  }

  static json(body, init = {}) {
    return new MockNextResponse(body, { ...init, kind: "json" });
  }

  static next() {
    return new MockNextResponse(null, { status: 200, kind: "next" });
  }

  static redirect(url) {
    return new MockNextResponse(null, {
      status: 307,
      kind: "redirect",
      redirectUrl: String(url),
    });
  }
}

const nextServerMock = { NextResponse: MockNextResponse };

const workerAuth = loadTsModule(path.join(SRC_ROOT, "lib/worker-auth.ts"), {
  "next/server": nextServerMock,
});
const ceoAuth = loadTsModule(path.join(SRC_ROOT, "lib/auth.ts"));
const proxyMod = loadTsModule(path.join(SRC_ROOT, "proxy.ts"), {
  "next/server": nextServerMock,
});

function makeMockNextRequest(pathname, { authorization, sessionCookie } = {}) {
  const headers = new Headers();
  if (authorization !== undefined) {
    headers.set("authorization", authorization);
  }
  const cookieMap = new Map();
  if (sessionCookie !== undefined) {
    cookieMap.set(ceoAuth.SESSION_COOKIE_NAME, { value: sessionCookie });
  }
  return {
    url: `https://studio.example.test${pathname}`,
    nextUrl: new URL(`https://studio.example.test${pathname}`),
    headers,
    cookies: {
      get: (name) => cookieMap.get(name),
    },
  };
}

const VALID_WORKER_TOKEN = "curiohouse_worker_tok_test_0123456789abcdef";
const WRONG_WORKER_TOKEN = "curiohouse_worker_tok_test_0123456789abcdeX";
const VALID_CEO_SECRET = "curiohouse_ceo_session_secret_test_0123456789";

async function withEnv(overrides, fn) {
  const backup = {};
  for (const key of Object.keys(overrides)) {
    backup[key] = process.env[key];
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(overrides)) {
      if (backup[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = backup[key];
      }
    }
  }
}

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
  // -------------------------------------------------------------------------
  // 1. Worker Auth (`web/src/lib/worker-auth.ts`)
  // -------------------------------------------------------------------------
  await test("1. worker-auth: valid Bearer token accepted, missing/wrong/malformed rejected", async () => {
    await withEnv({ WORKER_API_TOKEN: VALID_WORKER_TOKEN }, async () => {
      assert.equal(workerAuth.isWorkerApiTokenConfigured(), true);
      assert.equal(
        workerAuth.verifyWorkerBearerToken(`Bearer ${VALID_WORKER_TOKEN}`),
        true
      );
      assert.equal(
        workerAuth.verifyWorkerBearerToken(`bearer ${VALID_WORKER_TOKEN}`),
        true
      );

      // Missing / empty
      assert.equal(workerAuth.verifyWorkerBearerToken(undefined), false);
      assert.equal(workerAuth.verifyWorkerBearerToken(null), false);
      assert.equal(workerAuth.verifyWorkerBearerToken(""), false);
      assert.equal(workerAuth.verifyWorkerBearerToken("   "), false);

      // Wrong token (same length, shorter, prefix)
      assert.equal(
        workerAuth.verifyWorkerBearerToken(`Bearer ${WRONG_WORKER_TOKEN}`),
        false
      );
      assert.equal(
        workerAuth.verifyWorkerBearerToken(`Bearer ${VALID_WORKER_TOKEN.slice(0, 20)}`),
        false
      );
      assert.equal(
        workerAuth.verifyWorkerBearerToken(`Bearer ${VALID_WORKER_TOKEN}extra`),
        false
      );

      // Malformed Authorization headers
      assert.equal(
        workerAuth.verifyWorkerBearerToken(`Basic ${VALID_WORKER_TOKEN}`),
        false
      );
      assert.equal(workerAuth.verifyWorkerBearerToken("Bearer"), false);
      assert.equal(workerAuth.verifyWorkerBearerToken("Bearer "), false);
      assert.equal(
        workerAuth.verifyWorkerBearerToken(`Bearer ${VALID_WORKER_TOKEN} extra`),
        false
      );
      assert.equal(
        workerAuth.verifyWorkerBearerToken(`Bearer ${VALID_WORKER_TOKEN}\r\n`),
        false
      );
      assert.equal(workerAuth.verifyWorkerBearerToken(VALID_WORKER_TOKEN), false);
    });
  });

  await test("2. worker-auth: unset, blank, short, or multiline WORKER_API_TOKEN fails closed", async () => {
    for (const badEnv of [undefined, "", "   ", "too-short-123", `${VALID_WORKER_TOKEN}\ninjected`]) {
      await withEnv({ WORKER_API_TOKEN: badEnv }, async () => {
        assert.equal(workerAuth.isWorkerApiTokenConfigured(), false);
        assert.equal(
          workerAuth.verifyWorkerBearerToken(`Bearer ${VALID_WORKER_TOKEN}`),
          false
        );
        if (typeof badEnv === "string" && badEnv.trim().length > 0) {
          assert.equal(
            workerAuth.verifyWorkerBearerToken(`Bearer ${badEnv.trim()}`),
            false
          );
        }
      });
    }
  });

  await test("3. worker-auth: responses enforce no-store, generic 401 oracle resistance, and zero token leakage", async () => {
    const logged = [];
    const origLog = console.log;
    const origWarn = console.warn;
    const origErr = console.error;
    console.log = (...args) => logged.push(args.join(" "));
    console.warn = (...args) => logged.push(args.join(" "));
    console.error = (...args) => logged.push(args.join(" "));
    try {
      await withEnv({ WORKER_API_TOKEN: VALID_WORKER_TOKEN }, async () => {
        const resMissing = await proxyMod.proxy(
          makeMockNextRequest("/api/worker/ai-text/claim")
        );
        const resWrong = await proxyMod.proxy(
          makeMockNextRequest("/api/worker/ai-text/claim", {
            authorization: `Bearer ${WRONG_WORKER_TOKEN}`,
          })
        );
        assert.equal(resMissing.status, 401);
        assert.equal(resWrong.status, 401);
        assert.deepEqual(await resMissing.json(), await resWrong.json());
        assert.equal(
          resMissing.headers.get("cache-control"),
          "no-store, no-cache, must-revalidate"
        );
        const serialized = JSON.stringify({
          body: await resWrong.json(),
          headers: Object.fromEntries(resWrong.headers.entries()),
        });
        assert.equal(serialized.includes(VALID_WORKER_TOKEN), false);
        assert.equal(serialized.includes(WRONG_WORKER_TOKEN), false);
      });

      await withEnv({ WORKER_API_TOKEN: undefined }, async () => {
        const resUnset = await proxyMod.proxy(
          makeMockNextRequest("/api/worker/ai-text/claim", {
            authorization: `Bearer ${VALID_WORKER_TOKEN}`,
          })
        );
        assert.equal(resUnset.status, 401);
        const body = await resUnset.json();
        assert.equal(body.code, "UNAUTHORIZED");
        assert.equal(JSON.stringify(body).includes("WORKER_API_TOKEN"), false);
      });

      const errRes = workerAuth.workerJsonErrorResponse(
        409,
        "CONFLICT_STALE_FENCING_TOKEN",
        "Lease sudah tidak aktif."
      );
      assert.equal(errRes.status, 409);
      assert.equal(
        errRes.headers.get("cache-control"),
        "no-store, no-cache, must-revalidate"
      );
      assert.deepEqual(await errRes.json(), {
        ok: false,
        code: "CONFLICT_STALE_FENCING_TOKEN",
        error: "Lease sudah tidak aktif.",
      });
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origErr;
    }

    const joinedLogs = logged.join("\n");
    assert.equal(joinedLogs.includes(VALID_WORKER_TOKEN), false);
    assert.equal(joinedLogs.includes(WRONG_WORKER_TOKEN), false);
  });

  // -------------------------------------------------------------------------
  // 2. Proxy Boundary (`web/src/proxy.ts`)
  // -------------------------------------------------------------------------
  await test("4. proxy: Worker routes accept valid Bearer token without CEO cookie and reject missing/wrong/CEO-only", async () => {
    await withEnv(
      {
        WORKER_API_TOKEN: VALID_WORKER_TOKEN,
        CEO_SESSION_SECRET: VALID_CEO_SECRET,
      },
      async () => {
        const ceoCookie = await ceoAuth.createSessionToken();
        assert.ok(ceoCookie);

        const workerPaths = [
          "/api/worker/ai-text/claim",
          "/api/worker/ai-text/heartbeat",
          "/api/worker/ai-text/complete",
          "/api/worker/ai-text/fail",
          "/api/worker/quarantine",
          "/api/worker/finalization-status",
          "/api/worker/presence",
        ];

        for (const p of workerPaths) {
          assert.equal(workerAuth.isWorkerApiPath(p), true, `Expected worker path: ${p}`);

          // Valid Bearer token WITHOUT CEO cookie -> allowed
          const okRes = await proxyMod.proxy(
            makeMockNextRequest(p, {
              authorization: `Bearer ${VALID_WORKER_TOKEN}`,
            })
          );
          assert.equal(okRes.kind, "next", `Valid Bearer failed on ${p}`);

          // Missing Bearer token -> 401
          const noAuthRes = await proxyMod.proxy(makeMockNextRequest(p));
          assert.equal(noAuthRes.status, 401, `Missing auth not blocked on ${p}`);

          // Wrong Bearer token -> 401
          const wrongRes = await proxyMod.proxy(
            makeMockNextRequest(p, {
              authorization: `Bearer ${WRONG_WORKER_TOKEN}`,
            })
          );
          assert.equal(wrongRes.status, 401, `Wrong Bearer not blocked on ${p}`);

          // CEO cookie alone WITHOUT Bearer token -> 401 (strict isolation)
          const ceoOnlyRes = await proxyMod.proxy(
            makeMockNextRequest(p, { sessionCookie: ceoCookie })
          );
          assert.equal(
            ceoOnlyRes.status,
            401,
            `CEO cookie must NOT bypass Worker Bearer auth on ${p}`
          );
        }
      }
    );
  });

  await test("5. proxy: CEO routes reject valid Worker Bearer token without CEO cookie and accept valid CEO cookie", async () => {
    await withEnv(
      {
        WORKER_API_TOKEN: VALID_WORKER_TOKEN,
        CEO_SESSION_SECRET: VALID_CEO_SECRET,
      },
      async () => {
        const ceoCookie = await ceoAuth.createSessionToken();
        assert.ok(ceoCookie);

        const ceoRoutes = [
          "/api/worker/jobs",
          "/api/worker/quarantine/clear",
          "/api/studio/state",
          "/api/studio/actions",
          "/api/studio/quarantine/clear",
          "/api/ai/nolan",
          "/api/worker/unknown-route",
        ];

        for (const p of ceoRoutes) {
          assert.equal(workerAuth.isWorkerApiPath(p), false, `Must NOT be worker path: ${p}`);

          // Valid Worker Bearer token WITHOUT CEO cookie -> 401
          const bearerRes = await proxyMod.proxy(
            makeMockNextRequest(p, {
              authorization: `Bearer ${VALID_WORKER_TOKEN}`,
            })
          );
          assert.equal(
            bearerRes.status,
            401,
            `Worker Bearer token must NOT access CEO route ${p}`
          );

          // Valid CEO cookie -> allowed
          const ceoRes = await proxyMod.proxy(
            makeMockNextRequest(p, { sessionCookie: ceoCookie })
          );
          assert.equal(ceoRes.kind, "next", `Valid CEO cookie failed on ${p}`);
        }
      }
    );
  });

  await test("6. proxy: public routes and wildcard/traversal guards behave safely", async () => {
    await withEnv(
      {
        WORKER_API_TOKEN: VALID_WORKER_TOKEN,
        CEO_SESSION_SECRET: VALID_CEO_SECRET,
      },
      async () => {
        for (const pub of ["/login", "/api/auth/login", "/api/auth/logout", "/manifest.json"]) {
          const res = await proxyMod.proxy(makeMockNextRequest(pub));
          assert.equal(res.kind, "next", `Public path broken: ${pub}`);
        }

        // Unauthenticated browser root redirects to /login
        const rootRes = await proxyMod.proxy(makeMockNextRequest("/"));
        assert.equal(rootRes.kind, "redirect");
        assert.ok(rootRes.redirectUrl.endsWith("/login"));

        // Wildcard / nested / unregistered / encoded traversal edge cases must NOT match Worker boundary
        for (const edge of [
          "/api/worker/ai-text",
          "/api/worker/ai-text/",
          "/api/worker/ai-text/admin",
          "/api/worker/ai-text/claim/extra",
          "/api/worker/ai-text/heartbeat/extra",
          "/api/worker/ai-text/../jobs",
          "/api/worker/ai-text/%2e%2e/jobs",
          "/api/worker/ai-text/%63laim",
          "/api/worker/quarantine/clear",
          "/api/worker/quarantine/extra",
          "/api/worker/presence/extra",
          "/api/worker/finalization-status/extra",
        ]) {
          assert.equal(
            workerAuth.isWorkerApiPath(edge),
            false,
            `Edge path must NOT match Worker boundary: ${edge}`
          );
          // Even with a valid Worker Bearer token, these paths MUST be rejected by proxy (CEO-only default)
          const res = await proxyMod.proxy(
            makeMockNextRequest(edge, {
              authorization: `Bearer ${VALID_WORKER_TOKEN}`,
            })
          );
          assert.equal(
            res.status,
            401,
            `Bearer token must NOT gain access to unregistered/nested path: ${edge}`
          );
        }

        // Direct coverage for workerForbiddenResponse & workerJsonSuccessResponse
        const forbRes = workerAuth.workerForbiddenResponse();
        assert.equal(forbRes.status, 403);
        assert.equal(
          forbRes.headers.get("cache-control"),
          "no-store, no-cache, must-revalidate"
        );
        assert.deepEqual(await forbRes.json(), {
          ok: false,
          code: "FORBIDDEN",
          error: "Akses worker ditolak.",
        });

        const okJsonRes = workerAuth.workerJsonSuccessResponse({ ok: true, ping: 1 }, 201);
        assert.equal(okJsonRes.status, 201);
        assert.equal(
          okJsonRes.headers.get("cache-control"),
          "no-store, no-cache, must-revalidate"
        );
        assert.deepEqual(await okJsonRes.json(), { ok: true, ping: 1 });
      }
    );
  });

  // -------------------------------------------------------------------------
  // 3. Supabase Types (`web/src/lib/supabase/types.ts`) — TypeScript Compiler Check
  // -------------------------------------------------------------------------
  await test("7. supabase/types.ts: compiles cleanly with ai_text, Migration 006 tables/columns, and all RPCs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "curio-m35c-types-"));
    const checkFile = path.join(tmpDir, "typecheck.ts");
    const typesImportPath = path
      .join(SRC_ROOT, "lib/supabase/types")
      .replace(/\\/g, "/");

    const source = `
import type {
  Database,
  WorkerJobType,
  WorkerJobProvider,
  WorkerResourceKey,
  WorkerResourceLeaseStatus,
  WorkerQuarantineAuditAction,
  WorkerQuarantineAuditActor,
} from "${typesImportPath}";

const jt1: WorkerJobType = "ai_text";
const jt2: WorkerJobType = "render";
const jt3: WorkerJobType = "audio";
const jt4: WorkerJobType = "yt_dlp";
const prov: WorkerJobProvider = "antigravity_cli";
const rKey: WorkerResourceKey = "heavy_compute";
const rStatus: WorkerResourceLeaseStatus = "quarantined";
const aAct: WorkerQuarantineAuditAction = "attached_report";
const aActor: WorkerQuarantineAuditActor = "sweeper";

type JobRow = Database["public"]["Tables"]["worker_jobs"]["Row"];
type LeaseRow = Database["public"]["Tables"]["worker_resource_leases"]["Row"];
type AuditRow = Database["public"]["Tables"]["worker_quarantine_audit_logs"]["Row"];
type Fns = Database["public"]["Functions"];

const _checkJobCols: Pick<
  JobRow,
  | "fencing_token"
  | "finalized_fencing_token"
  | "finalized_by_worker_id"
  | "last_requeued_fencing_token"
  | "last_requeued_by_worker_id"
  | "config_snapshot_json"
  | "fallback_count"
  | "provider_used"
> = {
  fencing_token: 1,
  finalized_fencing_token: 1,
  finalized_by_worker_id: "w-1",
  last_requeued_fencing_token: null,
  last_requeued_by_worker_id: null,
  config_snapshot_json: { agent_id: "nolan" },
  fallback_count: 0,
  provider_used: prov,
};

const _checkLeaseCols: Pick<
  LeaseRow,
  | "resource_key"
  | "status"
  | "fencing_token"
  | "holder_worker_id"
  | "holder_job_id"
  | "lease_expires_at"
  | "quarantine_id"
  | "quarantine_epoch"
  | "last_cleared_quarantine_id"
  | "last_cleared_epoch"
> = {
  resource_key: rKey,
  status: rStatus,
  fencing_token: 3,
  holder_worker_id: null,
  holder_job_id: null,
  lease_expires_at: null,
  quarantine_id: "11111111-1111-4111-8111-111111111111",
  quarantine_epoch: 1,
  last_cleared_quarantine_id: null,
  last_cleared_epoch: 0,
};

const _checkAuditCols: Pick<
  AuditRow,
  "quarantine_id" | "quarantine_epoch" | "action" | "actor" | "actor_ref" | "reason"
> = {
  quarantine_id: "11111111-1111-4111-8111-111111111111",
  quarantine_epoch: 1,
  action: aAct,
  actor: aActor,
  actor_ref: "worker-1",
  reason: "test",
};

// Verify Migration 006 RPC parameter contracts
const _claimLight: Fns["worker_claim_light_job"]["Args"] = { p_worker_id: "w1", p_job_types: ["audio"] };
const _claimHeavy: Fns["worker_claim_heavy_job"]["Args"] = { p_worker_id: "w1", p_job_types: ["ai_text"], p_lease_ttl_seconds: 90 };
const _hbHeavy: Fns["worker_heartbeat_heavy_job"]["Args"] = { p_job_id: "j1", p_worker_id: "w1", p_fencing_token: 1, p_lease_ttl_seconds: 90 };
const _compRender: Fns["worker_complete_render_job"]["Args"] = { p_job_id: "j1", p_worker_id: "w1", p_fencing_token: 1, p_video_url: "storage://curiohouse-media/a.mp4", p_process_confirmed_stopped: true };
const _compAi: Fns["worker_complete_ai_text_job"]["Args"] = { p_job_id: "j1", p_worker_id: "w1", p_fencing_token: 1, p_result_json: {}, p_process_confirmed_stopped: true, p_provider_used: "antigravity_cli" };
const _failHeavy: Fns["worker_fail_heavy_job"]["Args"] = { p_job_id: "j1", p_worker_id: "w1", p_fencing_token: 1, p_error: "err", p_error_code: "validation_failed", p_retryable: false, p_process_confirmed_stopped: true };
const _reportQ: Fns["worker_report_quarantine"]["Args"] = { p_worker_id: "w1", p_quarantine_id: "q1", p_reason: "abandoned", p_fencing_token: 1 };
const _clearQ: Fns["studio_clear_quarantine"]["Args"] = { p_expected_quarantine_id: "q1", p_expected_epoch: 1, p_reason: "verified", p_confirmed_processes_stopped: true, p_ceo_session_ref: "ceo-1" };
const _finStatus: Fns["worker_get_job_finalization_status"]["Args"] = { p_job_id: "j1", p_worker_id: "w1", p_fencing_token: 1 };

// Verify legacy RPCs remain intact
const _legacyEnq: Fns["worker_enqueue_job"]["Args"] = { p_episode_id: "e1", p_job_type: "ai_text" };
const _legacyClaim: Fns["worker_claim_next_job"]["Args"] = { p_worker_id: "w1" };
const _legacyApprove: Fns["studio_approve_episode"]["Args"] = { p_episode_id: "e1" };
const _legacyReset: Fns["studio_reset_agents_idle"]["Args"] = {};

export {
  jt1, jt2, jt3, jt4, _checkJobCols, _checkLeaseCols, _checkAuditCols,
  _claimLight, _claimHeavy, _hbHeavy, _compRender, _compAi, _failHeavy,
  _reportQ, _clearQ, _finStatus, _legacyEnq, _legacyClaim, _legacyApprove, _legacyReset,
};
`;

    try {
      fs.writeFileSync(checkFile, source, "utf8");
      const program = ts.createProgram([checkFile], {
        noEmit: true,
        strict: true,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        skipLibCheck: true,
      });
      const diagnostics = ts.getPreEmitDiagnostics(program);
      if (diagnostics.length > 0) {
        const formatted = diagnostics
          .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
          .join("\n");
        assert.fail(`TypeScript type-check failed:\n${formatted}`);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${results.length})`);
}

run();
