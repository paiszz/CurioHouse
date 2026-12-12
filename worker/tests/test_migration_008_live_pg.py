"""Milestone 3.5D Stage 1 — Live Disposable PostgreSQL 16 Validation for Migration 008.

Executes Migrations 001 -> 008 against a clean, disposable local PostgreSQL 16
database (refuses any remote `supabase.co` host) and validates T11–T22 plus
concurrency, lock order, RLS/grants, drain/recovery, atomic rollback, and
agent-state ownership invariants.

Requires:
  - `CURIOHOUSE_TEST_PG_DSN` pointing to a local disposable PostgreSQL 16 DB.
  - `psycopg` (v3) installed in the test environment.
"""

from __future__ import annotations

import json
import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

try:
    import psycopg
    from psycopg import errors as pg_errors
    from psycopg.rows import dict_row
except ImportError:  # pragma: no cover
    psycopg = None  # type: ignore[assignment]
    pg_errors = None  # type: ignore[assignment]
    dict_row = None  # type: ignore[assignment]

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = REPO_ROOT / "supabase" / "migrations"
MIGRATION_FILES = [
    "20261127000100_init_core_schema.sql",
    "20261127000200_enable_rls_policies.sql",
    "20261128000100_studio_transactional_actions.sql",
    "20261128000200_worker_queue_and_storage.sql",
    "20261129000100_ekko_atomic_render_finalization.sql",
    "20261205000100_curiohouse_ai_text_resource_governance.sql",
    "20261212000100_curiohouse_ai_text_atomic_complete_and_presence.sql",
    "20261212000200_curiohouse_manual_fallback_governance.sql",
]

SUPABASE_COMPAT_BOOTSTRAP_SQL = """
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end;
$$;
grant usage on schema public to anon, authenticated, service_role;

create schema if not exists storage;
grant usage on schema storage to service_role;

create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null references storage.buckets(id),
  name text not null
);

alter table storage.objects enable row level security;
"""


def _get_safe_local_dsn() -> str | None:
    dsn = (os.environ.get("CURIOHOUSE_TEST_PG_DSN") or "").strip()
    if not dsn:
        return None
    lower = dsn.lower()
    if "supabase.co" in lower or "supabase.com" in lower:
        raise RuntimeError("REFUSED: CURIOHOUSE_TEST_PG_DSN must NEVER target remote Supabase.")
    if not any(h in lower for h in ("localhost", "127.0.0.1", "::1")):
        raise RuntimeError("REFUSED: CURIOHOUSE_TEST_PG_DSN must target a local disposable PostgreSQL instance.")
    return dsn


@unittest.skipUnless(
    psycopg is not None and bool(os.environ.get("CURIOHOUSE_TEST_PG_DSN")),
    "Requires psycopg and local disposable CURIOHOUSE_TEST_PG_DSN (PostgreSQL 16).",
)
class TestMigration008LivePostgreSQL16(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        dsn = _get_safe_local_dsn()
        assert dsn is not None
        cls.dsn = dsn
        with psycopg.connect(cls.dsn, autocommit=True) as conn:
            conn.execute("drop schema if exists storage cascade; drop schema if exists public cascade; create schema public;")
            conn.execute(SUPABASE_COMPAT_BOOTSTRAP_SQL)
            for fname in MIGRATION_FILES:
                sql = (MIGRATIONS_DIR / fname).read_text(encoding="utf-8")
                conn.execute(sql)

            conn.execute(
                """
                insert into public.channels (slug, name, style_type, tone_prompt, voice_id)
                values
                  ('distriklol', 'Distriklol', 'hybrid_25d', 'Absurd comedy', 'id-ID-ArdiNeural'),
                  ('lunavault', 'LunaVault', 'documentary_collage', 'Mystery noir', 'id-ID-ArdiNeural')
                on conflict (slug) do nothing;
                """
            )
            conn.execute(
                """
                insert into public.agent_states (agent_id, name, state, bubble_text)
                values
                  ('boss', 'Bos', 'idle', ''),
                  ('nolan', 'Nolan', 'idle', ''),
                  ('tifa', 'Tifa', 'idle', ''),
                  ('rohan', 'Rohan', 'idle', ''),
                  ('marika', 'Marika', 'idle', ''),
                  ('ekko', 'Ekko', 'idle', ''),
                  ('evelyn', 'Evelyn', 'idle', '')
                on conflict (agent_id) do nothing;
                """
            )

    def _connect(self, *, autocommit: bool = True) -> Any:
        return psycopg.connect(self.dsn, autocommit=autocommit, row_factory=dict_row)

    def _reset_state(self) -> tuple[str, str]:
        with self._connect() as conn:
            conn.execute(
                """
                insert into public.worker_fallback_policy (
                  policy_key, per_provider_timeout_seconds, provider_count,
                  default_lease_ttl_seconds, grace_period_seconds
                )
                values ('manual_3tier', 15, 3, 120, 30)
                on conflict (policy_key) do update
                set per_provider_timeout_seconds = 15,
                    provider_count = 3,
                    default_lease_ttl_seconds = 120,
                    grace_period_seconds = 30;
                """
            )
            conn.execute(
                """
                update public.worker_resource_leases
                set status = 'free', holder_worker_id = null, holder_job_id = null,
                    lease_expires_at = null, quarantine_id = null, quarantine_reason = null,
                    quarantined_at = null
                where resource_key = 'heavy_compute';
                """
            )
            conn.execute("delete from public.worker_fallback_attempts;")
            conn.execute("delete from public.worker_jobs;")
            conn.execute("delete from public.ideas_ledger;")
            conn.execute("delete from public.episodes;")
            conn.execute("update public.agent_states set state = 'idle', bubble_text = '', current_episode_id = null;")
            ch_id = conn.execute("select id from public.channels where slug = 'distriklol'").fetchone()["id"]
            ep_id = conn.execute(
                """
                insert into public.episodes (channel_id, episode_number, status, selected_script, video_url)
                values (%s, 1, 'draft', 'Script uji lengkap.', 'https://cdn.example/video.mp4')
                returning id;
                """,
                (ch_id,),
            ).fetchone()["id"]
            return str(ch_id), str(ep_id)

    def _create_failed_ai_text_job(
        self,
        conn: Any,
        ep_id: str,
        agent_id: str = "nolan",
        *,
        ep_status: str | None = None,
        fallback_count: int = 0,
        status: str = "failed",
        locked_by: str | None = None,
        include_snapshot: bool = True,
    ) -> str:
        default_status = {
            "nolan": "draft",
            "tifa": "researching",
            "rohan": "scripting",
            "evelyn": "rendering",
        }[agent_id]
        conn.execute(
            "update public.episodes set status = %s where id = %s",
            (ep_status or default_status, ep_id),
        )
        snap = (
            json.dumps(
                {
                    "agent_id": agent_id,
                    "model": "DEFAULT",
                    "prompt": f"SSOT prompt for {agent_id}",
                }
            )
            if include_snapshot
            else None
        )
        payload = json.dumps({"agent_id": agent_id})
        row = conn.execute(
            """
            insert into public.worker_jobs (
              episode_id, job_type, payload_json, config_snapshot_json,
              status, locked_by, fallback_count, last_error
            )
            values (%s, 'ai_text', %s::jsonb, %s::jsonb, %s, %s, %s, 'validation_failed')
            returning id;
            """,
            (ep_id, payload, snap, status, locked_by, fallback_count),
        ).fetchone()
        return str(row["id"])

    # ------------------------------------------------------------------
    # 1. Schema, unambiguous signatures, RLS, and service_role read-only policy
    # ------------------------------------------------------------------
    def test_01_fresh_migrations_001_to_008_rls_grants_and_policy_read_only(self) -> None:
        with self._connect() as conn:
            # Verify seeded policy values
            pol = conn.execute(
                "select * from public.worker_fallback_policy where policy_key = 'manual_3tier'"
            ).fetchone()
            self.assertIsNotNone(pol)
            self.assertEqual(pol["per_provider_timeout_seconds"], 15)
            self.assertEqual(pol["provider_count"], 3)
            self.assertEqual(pol["nominal_http_budget_seconds"], 45)
            self.assertEqual(pol["default_lease_ttl_seconds"], 120)
            self.assertEqual(pol["grace_period_seconds"], 30)

            # Verify RLS enabled on both new tables
            for tbl in ("worker_fallback_policy", "worker_fallback_attempts"):
                rls = conn.execute(
                    "select relrowsecurity from pg_class where relname = %s",
                    (tbl,),
                ).fetchone()
                self.assertTrue(rls["relrowsecurity"], f"RLS must be enabled on {tbl}")

            # Verify exact 1 unambiguous overload per new RPC
            for fn in (
                "studio_claim_manual_fallback",
                "studio_mark_manual_fallback_running",
                "studio_renew_manual_fallback_lease",
                "studio_complete_manual_fallback_atomic",
                "studio_fail_manual_fallback_attempt",
                "studio_recover_stale_manual_fallbacks",
            ):
                cnt = conn.execute(
                    """
                    select count(*) as c from pg_proc p
                    join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname = %s
                    """,
                    (fn,),
                ).fetchone()["c"]
                self.assertEqual(cnt, 1, f"Expected 1 signature for {fn}")

            # Verify anon & authenticated cannot read tables or execute RPCs
            for role in ("anon", "authenticated"):
                with self._connect(autocommit=False) as rconn:
                    rconn.execute(f"set local role {role};")
                    with self.assertRaises(pg_errors.InsufficientPrivilege):
                        rconn.execute("select * from public.worker_fallback_policy")
                    rconn.rollback()
                    rconn.execute(f"set local role {role};")
                    with self.assertRaises(pg_errors.InsufficientPrivilege):
                        rconn.execute("select * from public.worker_fallback_attempts")
                    rconn.rollback()
                    rconn.execute(f"set local role {role};")
                    with self.assertRaises(pg_errors.InsufficientPrivilege):
                        rconn.execute("select public.studio_recover_stale_manual_fallbacks()")
                    rconn.rollback()

            # Verify service_role can SELECT policy, CANNOT UPDATE/DELETE/INSERT policy, CANNOT DELETE attempts
            with self._connect(autocommit=False) as sconn:
                sconn.execute("set local role service_role;")
                row = sconn.execute("select policy_key from public.worker_fallback_policy").fetchone()
                self.assertEqual(row["policy_key"], "manual_3tier")
                with self.assertRaises(pg_errors.InsufficientPrivilege):
                    sconn.execute(
                        "update public.worker_fallback_policy set per_provider_timeout_seconds = 5 where policy_key = 'manual_3tier'"
                    )
                sconn.rollback()
                sconn.execute("set local role service_role;")
                with self.assertRaises(pg_errors.InsufficientPrivilege):
                    sconn.execute("delete from public.worker_fallback_policy")
                sconn.rollback()
                sconn.execute("set local role service_role;")
                with self.assertRaises(pg_errors.InsufficientPrivilege):
                    sconn.execute("delete from public.worker_fallback_attempts")
                sconn.rollback()

    # ------------------------------------------------------------------
    # 2. Quarantine Compatibility & No Worker Takeover
    # ------------------------------------------------------------------
    def test_02_quarantined_heavy_compute_allows_manual_fallback_and_forbids_worker_takeover(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            # Quarantine heavy_compute local lease
            conn.execute(
                """
                update public.worker_resource_leases
                set status = 'quarantined', quarantine_id = gen_random_uuid(),
                    quarantine_epoch = 1, quarantine_reason = 'WAIT_ABANDONED',
                    quarantined_at = now()
                where resource_key = 'heavy_compute';
                """
            )
            job_id = self._create_failed_ai_text_job(conn, ep_id, "nolan")

            # Allowed while quarantined!
            res = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-quar-0001', true, 'ceo:abc123', 'Manual fallback during local quarantine') as r",
                (job_id,),
            ).fetchone()["r"]
            self.assertFalse(res["idempotent_replay"])
            self.assertEqual(res["attempt_number"], 1)
            self.assertEqual(res["per_provider_timeout_ms"], 15000)
            self.assertEqual(res["nominal_http_budget_seconds"], 45)
            self.assertEqual(res["grace_period_seconds"], 30)

            # Reject queued, running, completed, cancelled, locked_by IS NOT NULL
            for bad_status, locked in (
                ("queued", None),
                ("running", "worker-1"),
                ("completed", None),
                ("cancelled", None),
                ("failed", "worker-ghost"),
            ):
                _, ep2 = self._reset_state()
                bad_job = self._create_failed_ai_text_job(
                    conn, ep2, "nolan", status=bad_status, locked_by=locked
                )
                with self.assertRaises(psycopg.ProgrammingError) as ctx:
                    conn.execute(
                        "select public.studio_claim_manual_fallback(%s, 'idem-bad-00001', true, 'ceo:abc', 'Try takeover')",
                        (bad_job,),
                    )
                self.assertEqual(ctx.exception.sqlstate, "P0409")
                self.assertIn("CONFLICT_JOB_NOT_ELIGIBLE_FOR_FALLBACK", str(ctx.exception))

            # Reject when another active ai_text job exists for the same episode
            _, ep3 = self._reset_state()
            failed_job = self._create_failed_ai_text_job(conn, ep3, "nolan", status="failed")
            self._create_failed_ai_text_job(conn, ep3, "nolan", status="queued")
            with self.assertRaises(psycopg.ProgrammingError) as ctx:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-act-00001', true, 'ceo:abc', 'Another job queued')",
                    (failed_job,),
                )
            self.assertEqual(ctx.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_ACTIVE_WORKER_JOB_EXISTS", str(ctx.exception))

    # ------------------------------------------------------------------
    # 3. Atomic Complete for ALL 4 Agents + CEO Approval Gate
    # ------------------------------------------------------------------
    def test_03_atomic_complete_all_four_agents_and_ceo_approval_gate(self) -> None:
        ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            # 1) Nolan
            nolan_job = self._create_failed_ai_text_job(conn, ep_id, "nolan")
            c1 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-nolan-001', true, 'ceo:1', 'Run Nolan fallback') as r",
                (nolan_job,),
            ).fetchone()["r"]
            conn.execute(
                "select public.studio_mark_manual_fallback_running(%s, %s, %s, 'idem-nolan-001')",
                (c1["attempt_id"], nolan_job, c1["fencing_token"]),
            )
            # antigravity_cli MUST be rejected on manual fallback complete
            with self.assertRaises(pg_errors.InvalidParameterValue):
                conn.execute(
                    "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-nolan-001', 'antigravity_cli', '{}'::jsonb, '{}'::jsonb)",
                    (c1["attempt_id"], nolan_job, c1["fencing_token"]),
                )
            nolan_domain = json.dumps(
                {
                    "agent_id": "nolan",
                    "ideas": [
                        {"title": "Ide Fallback 1", "summary": "Ringkasan 1", "source_url": None},
                        {"title": "Ide Fallback 2", "summary": "Ringkasan 2", "source_url": None},
                    ],
                }
            )
            done1 = conn.execute(
                "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-nolan-001', 'gemini', '{\"ok\":true}'::jsonb, %s::jsonb) as r",
                (c1["attempt_id"], nolan_job, c1["fencing_token"], nolan_domain),
            ).fetchone()["r"]
            self.assertEqual(done1["status"], "completed")
            self.assertEqual(done1["episode_status"], "researching")
            self.assertEqual(done1["ideas_inserted"], 2)
            self.assertEqual(
                conn.execute("select state from public.agent_states where agent_id = 'nolan'").fetchone()["state"],
                "waiting_approval",
            )
            idea_id = str(
                conn.execute(
                    "select id from public.ideas_ledger where channel_id = %s order by title asc limit 1",
                    (ch_id,),
                ).fetchone()["id"]
            )

            # 2) Tifa
            tifa_job = self._create_failed_ai_text_job(conn, ep_id, "tifa", ep_status="researching")
            c2 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-tifa-0001', true, 'ceo:1', 'Run Tifa fallback') as r",
                (tifa_job,),
            ).fetchone()["r"]
            tifa_domain = json.dumps(
                {
                    "agent_id": "tifa",
                    "hooks_json": [{"label": "A"}, {"label": "B"}, {"label": "C"}],
                    "selected_script": "Skrip fallback Tifa.",
                    "hook_score": 91,
                    "hype_score": 88,
                    "idea_id": idea_id,
                }
            )
            done2 = conn.execute(
                "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-tifa-0001', 'groq', '{\"ok\":true}'::jsonb, %s::jsonb) as r",
                (c2["attempt_id"], tifa_job, c2["fencing_token"], tifa_domain),
            ).fetchone()["r"]
            self.assertEqual(done2["episode_status"], "scripting")
            self.assertEqual(
                conn.execute("select status from public.ideas_ledger where id = %s", (idea_id,)).fetchone()["status"],
                "selected",
            )

            # 3) Rohan
            rohan_job = self._create_failed_ai_text_job(conn, ep_id, "rohan", ep_status="scripting")
            c3 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-rohan-001', true, 'ceo:1', 'Run Rohan fallback') as r",
                (rohan_job,),
            ).fetchone()["r"]
            rohan_domain = json.dumps(
                {
                    "agent_id": "rohan",
                    "storyboard_json": [{"s": 1}, {"s": 2}, {"s": 3}],
                }
            )
            done3 = conn.execute(
                "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-rohan-001', 'openrouter', '{\"ok\":true}'::jsonb, %s::jsonb) as r",
                (c3["attempt_id"], rohan_job, c3["fencing_token"], rohan_domain),
            ).fetchone()["r"]
            self.assertEqual(done3["episode_status"], "waiting_script_approval")

            # 4) Evelyn
            evelyn_job = self._create_failed_ai_text_job(conn, ep_id, "evelyn", ep_status="rendering")
            c4 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-evelyn-01', true, 'ceo:1', 'Run Evelyn fallback') as r",
                (evelyn_job,),
            ).fetchone()["r"]
            evelyn_domain = json.dumps(
                {
                    "agent_id": "evelyn",
                    "captions_json": [{"p": 1}, {"p": 2}, {"p": 3}, {"p": 4}],
                }
            )
            done4 = conn.execute(
                "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-evelyn-01', 'gemini', '{\"ok\":true}'::jsonb, %s::jsonb) as r",
                (c4["attempt_id"], evelyn_job, c4["fencing_token"], evelyn_domain),
            ).fetchone()["r"]
            self.assertEqual(done4["episode_status"], "waiting_final_approval")
            self.assertEqual(
                conn.execute("select state from public.agent_states where agent_id = 'evelyn'").fetchone()["state"],
                "waiting_approval",
            )

    # ------------------------------------------------------------------
    # 4. T11 & T12 — F-008-06 Claim Idempotency Replay BEFORE Eligibility Check
    # ------------------------------------------------------------------
    def test_04_t11_t12_f008_06_idempotent_replay_before_eligibility_checks(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            job_id = self._create_failed_ai_text_job(conn, ep_id, "rohan")
            c1 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-t11-key01', true, 'ceo:1', 'Attempt 1') as r",
                (job_id,),
            ).fetchone()["r"]

            # Replay while claimed -> CONFLICT_FALLBACK_IN_PROGRESS
            with self.assertRaises(psycopg.ProgrammingError) as ctx:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-t11-key01', true, 'ceo:1', 'Replay active')",
                    (job_id,),
                )
            self.assertEqual(ctx.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_FALLBACK_IN_PROGRESS", str(ctx.exception))

            # Mark running + replay mark_running idempotent
            r1 = conn.execute(
                "select public.studio_mark_manual_fallback_running(%s, %s, %s, 'idem-t11-key01') as r",
                (c1["attempt_id"], job_id, c1["fencing_token"]),
            ).fetchone()["r"]
            self.assertFalse(r1["idempotent_replay"])
            r2 = conn.execute(
                "select public.studio_mark_manual_fallback_running(%s, %s, %s, 'idem-t11-key01') as r",
                (c1["attempt_id"], job_id, c1["fencing_token"]),
            ).fetchone()["r"]
            self.assertTrue(r2["idempotent_replay"])

            # Complete job (worker_jobs.status transitions failed -> completed)
            dom = json.dumps({"agent_id": "rohan", "storyboard_json": [{"s": 1}, {"s": 2}, {"s": 3}]})
            conn.execute(
                "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-t11-key01', 'gemini', '{\"ok\":true}'::jsonb, %s::jsonb)",
                (c1["attempt_id"], job_id, c1["fencing_token"], dom),
            )
            # Complete replay idempotent
            comp_rep = conn.execute(
                "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-t11-key01', 'gemini', '{\"ok\":true}'::jsonb, %s::jsonb) as r",
                (c1["attempt_id"], job_id, c1["fencing_token"], dom),
            ).fetchone()["r"]
            self.assertTrue(comp_rep["idempotent_replay"])

            # T11: Replay claim with SAME key AFTER job is completed -> idempotent_replay: true!
            claim_rep = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-t11-key01', true, 'ceo:1', 'Replay post-complete') as r",
                (job_id,),
            ).fetchone()["r"]
            self.assertTrue(claim_rep["idempotent_replay"])
            self.assertEqual(claim_rep["status"], "completed")
            self.assertEqual(claim_rep["fallback_count"], 1)
            self.assertEqual(
                conn.execute("select fallback_count from public.worker_jobs where id = %s", (job_id,)).fetchone()["fallback_count"],
                1,
            )

            # T12: Claim with NEW key AFTER job is completed -> CONFLICT_JOB_NOT_ELIGIBLE_FOR_FALLBACK
            with self.assertRaises(psycopg.ProgrammingError) as ctx2:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-t12-new02', true, 'ceo:1', 'New key post-complete')",
                    (job_id,),
                )
            self.assertEqual(ctx2.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_JOB_NOT_ELIGIBLE_FOR_FALLBACK", str(ctx2.exception))

    # ------------------------------------------------------------------
    # 5. Two-Attempt Cap, Consumption at Claim, Historical fallback_count, CEO Approval
    # ------------------------------------------------------------------
    def test_05_two_attempt_cap_consumed_at_claim_and_historical_fallback_count(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            job_id = self._create_failed_ai_text_job(conn, ep_id, "rohan")

            # Missing CEO approval rejected
            with self.assertRaises(psycopg.ProgrammingError) as ctx:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-noapp-001', false, 'ceo:1', 'No approval')",
                    (job_id,),
                )
            self.assertEqual(ctx.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_CEO_APPROVAL_REQUIRED", str(ctx.exception))

            # Attempt 1 -> fallback_count immediately 1
            a1 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-cap-00001', true, 'ceo:1', 'Attempt 1') as r",
                (job_id,),
            ).fetchone()["r"]
            self.assertEqual(a1["attempt_number"], 1)
            self.assertEqual(
                conn.execute("select fallback_count from public.worker_jobs where id = %s", (job_id,)).fetchone()["fallback_count"],
                1,
            )
            # Fail Attempt 1 cleanly (claimed, not started -> terminal failed)
            f1 = conn.execute(
                "select public.studio_fail_manual_fallback_attempt(%s, %s, %s, 'idem-cap-00001', 'validation_failed', 'Bad schema', true) as r",
                (a1["attempt_id"], job_id, a1["fencing_token"]),
            ).fetchone()["r"]
            self.assertEqual(f1["status"], "failed")

            # Reusing failed key rejected -> CONFLICT_IDEMPOTENCY_KEY_EXHAUSTED
            with self.assertRaises(psycopg.ProgrammingError) as ctx:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-cap-00001', true, 'ceo:1', 'Reuse failed key')",
                    (job_id,),
                )
            self.assertEqual(ctx.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_IDEMPOTENCY_KEY_EXHAUSTED", str(ctx.exception))

            # Attempt 2 -> fallback_count = 2
            a2 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-cap-00002', true, 'ceo:1', 'Attempt 2') as r",
                (job_id,),
            ).fetchone()["r"]
            self.assertEqual(a2["attempt_number"], 2)
            self.assertGreater(a2["fencing_token"], a1["fencing_token"])
            conn.execute(
                "select public.studio_fail_manual_fallback_attempt(%s, %s, %s, 'idem-cap-00002', 'validation_failed', 'Bad schema 2', true)",
                (a2["attempt_id"], job_id, a2["fencing_token"]),
            )

            # Attempt 3 -> CONFLICT_FALLBACK_LIMIT_REACHED
            with self.assertRaises(psycopg.ProgrammingError) as ctx3:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-cap-00003', true, 'ceo:1', 'Attempt 3')",
                    (job_id,),
                )
            self.assertEqual(ctx3.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_FALLBACK_LIMIT_REACHED", str(ctx3.exception))

            # Historical job with fallback_count = 1 starts at attempt_number = 2
            _, ep_h1 = self._reset_state()
            hist1 = self._create_failed_ai_text_job(conn, ep_h1, "rohan", fallback_count=1)
            ah1 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-hist-0001', true, 'ceo:1', 'Hist 1') as r",
                (hist1,),
            ).fetchone()["r"]
            self.assertEqual(ah1["attempt_number"], 2)
            self.assertEqual(ah1["fallback_count"], 2)

            # Historical job with fallback_count = 2 immediately rejected
            _, ep_h2 = self._reset_state()
            hist2 = self._create_failed_ai_text_job(conn, ep_h2, "rohan", fallback_count=2)
            with self.assertRaises(psycopg.ProgrammingError) as ctxh:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-hist-0002', true, 'ceo:1', 'Hist 2')",
                    (hist2,),
                )
            self.assertEqual(ctxh.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_FALLBACK_LIMIT_REACHED", str(ctxh.exception))

    # ------------------------------------------------------------------
    # 6. T13, T18, T19, T20 — Draining Safety & Overlap Prevention
    # ------------------------------------------------------------------
    def test_06_t13_t18_t19_t20_draining_safety_and_overlap_prevention(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            job_id = self._create_failed_ai_text_job(conn, ep_id, "rohan")
            a1 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-drain-001', true, 'ceo:1', 'Attempt 1') as r",
                (job_id,),
            ).fetchone()["r"]
            conn.execute(
                "select public.studio_mark_manual_fallback_running(%s, %s, %s, 'idem-drain-001')",
                (a1["attempt_id"], job_id, a1["fencing_token"]),
            )

            # T13/T18/T20: abort/event-loop-delay/timeout MUST enter draining (NOT failed)
            f1 = conn.execute(
                "select public.studio_fail_manual_fallback_attempt(%s, %s, %s, 'idem-drain-001', 'abort_triggered', 'Event loop delay timeout', false) as r",
                (a1["attempt_id"], job_id, a1["fencing_token"]),
            ).fetchone()["r"]
            self.assertEqual(f1["status"], "draining")
            self.assertEqual(f1["provider_termination_state"], "unconfirmed")
            self.assertIsNotNone(f1["drain_until"])

            # Verify drain_until >= started_at + 75 seconds (45s nominal budget + 30s grace)
            diff_sec = conn.execute(
                "select extract(epoch from (drain_until - started_at)) as d from public.worker_fallback_attempts where attempt_id = %s",
                (a1["attempt_id"],),
            ).fetchone()["d"]
            self.assertGreaterEqual(float(diff_sec), 74.5)

            # T19: Attempt 2 BEFORE drain_until MUST be rejected with CONFLICT_FALLBACK_DRAINING
            with self.assertRaises(psycopg.ProgrammingError) as ctx:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-drain-002', true, 'ceo:1', 'Early attempt 2')",
                    (job_id,),
                )
            self.assertEqual(ctx.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_FALLBACK_DRAINING", str(ctx.exception))

            # Advance drain_until into the past -> Attempt 2 succeeds via conservative lazy recovery
            conn.execute(
                "update public.worker_fallback_attempts set drain_until = now() - interval '2 seconds' where attempt_id = %s",
                (a1["attempt_id"],),
            )
            a2 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-drain-002', true, 'ceo:1', 'Attempt 2 after drain') as r",
                (job_id,),
            ).fetchone()["r"]
            self.assertEqual(a2["attempt_number"], 2)
            self.assertEqual(
                conn.execute("select status from public.worker_fallback_attempts where attempt_id = %s", (a1["attempt_id"],)).fetchone()["status"],
                "failed",
            )

    # ------------------------------------------------------------------
    # 7. Lease Renewal (Non-Resurrecting) & Crash Recovery Grace Window
    # ------------------------------------------------------------------
    def test_07_lease_renewal_non_resurrecting_and_crash_recovery_grace_window(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            job_id = self._create_failed_ai_text_job(conn, ep_id, "rohan")
            a1 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-lease-001', true, 'ceo:1', 'Attempt 1') as r",
                (job_id,),
            ).fetchone()["r"]

            # Active lease renewal succeeds
            ren = conn.execute(
                "select public.studio_renew_manual_fallback_lease(%s, %s, %s, 120) as r",
                (a1["attempt_id"], job_id, a1["fencing_token"]),
            ).fetchone()["r"]
            self.assertEqual(ren["status"], "claimed")

            # Expire lease by 10s (still within 30s grace window!)
            conn.execute(
                """
                update public.worker_fallback_attempts
                set claimed_at = now() - interval '130 seconds',
                    lease_expires_at = now() - interval '10 seconds'
                where attempt_id = %s
                """,
                (a1["attempt_id"],),
            )
            # Renew MUST reject expired lease (non-resurrecting)
            with self.assertRaises(psycopg.ProgrammingError) as ctx1:
                conn.execute(
                    "select public.studio_renew_manual_fallback_lease(%s, %s, %s, 120)",
                    (a1["attempt_id"], job_id, a1["fencing_token"]),
                )
            self.assertEqual(ctx1.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_STALE_FALLBACK_ATTEMPT", str(ctx1.exception))

            # Attempt 2 inside grace window MUST reject CONFLICT_FALLBACK_IN_GRACE_PERIOD
            with self.assertRaises(psycopg.ProgrammingError) as ctx2:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-lease-002', true, 'ceo:1', 'Too early')",
                    (job_id,),
                )
            self.assertEqual(ctx2.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_FALLBACK_IN_GRACE_PERIOD", str(ctx2.exception))

            # Sweeper before grace expires recovers 0
            sw0 = conn.execute("select public.studio_recover_stale_manual_fallbacks() as r").fetchone()["r"]
            self.assertEqual(sw0["recovered_count"], 0)

            # Move past grace window (expired 35s ago) -> sweeper recovers Attempt 1 to failed & agent_states -> error
            conn.execute(
                """
                update public.worker_fallback_attempts
                set claimed_at = now() - interval '160 seconds',
                    lease_expires_at = now() - interval '35 seconds'
                where attempt_id = %s
                """,
                (a1["attempt_id"],),
            )
            sw1 = conn.execute("select public.studio_recover_stale_manual_fallbacks() as r").fetchone()["r"]
            self.assertEqual(sw1["recovered_count"], 1)
            self.assertEqual(sw1["recovered_expired_count"], 1)
            self.assertEqual(
                conn.execute("select status from public.worker_fallback_attempts where attempt_id = %s", (a1["attempt_id"],)).fetchone()["status"],
                "failed",
            )
            self.assertEqual(
                conn.execute("select state from public.agent_states where agent_id = 'rohan'").fetchone()["state"],
                "error",
            )

    # ------------------------------------------------------------------
    # 8. T21 — Late Provider Response Blocked by Fencing Token
    # ------------------------------------------------------------------
    def test_08_t21_late_provider_response_blocked_by_fencing_token(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            job_id = self._create_failed_ai_text_job(conn, ep_id, "rohan")
            a1 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-t21-att01', true, 'ceo:1', 'Attempt 1') as r",
                (job_id,),
            ).fetchone()["r"]
            conn.execute(
                "select public.studio_mark_manual_fallback_running(%s, %s, %s, 'idem-t21-att01')",
                (a1["attempt_id"], job_id, a1["fencing_token"]),
            )
            conn.execute(
                "select public.studio_fail_manual_fallback_attempt(%s, %s, %s, 'idem-t21-att01', 'provider_timeout', 'Timed out', false)",
                (a1["attempt_id"], job_id, a1["fencing_token"]),
            )
            conn.execute(
                "update public.worker_fallback_attempts set drain_until = now() - interval '5 seconds' where attempt_id = %s",
                (a1["attempt_id"],),
            )
            a2 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-t21-att02', true, 'ceo:1', 'Attempt 2') as r",
                (job_id,),
            ).fetchone()["r"]

            # Late Attempt 1 response tries to complete -> MUST be rejected (0 writes)
            dom = json.dumps({"agent_id": "rohan", "storyboard_json": [{"s": 1}, {"s": 2}, {"s": 3}]})
            with self.assertRaises(psycopg.ProgrammingError) as ctx:
                conn.execute(
                    "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-t21-att01', 'gemini', '{\"stale\":true}'::jsonb, %s::jsonb)",
                    (a1["attempt_id"], job_id, a1["fencing_token"], dom),
                )
            self.assertEqual(ctx.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_ALREADY_FINALIZED", str(ctx.exception))

            # Wrong fencing token against Attempt 2 -> rejected
            with self.assertRaises(psycopg.ProgrammingError) as ctx2:
                conn.execute(
                    "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-t21-att02', 'gemini', '{\"stale\":true}'::jsonb, %s::jsonb)",
                    (a2["attempt_id"], job_id, a1["fencing_token"], dom),
                )
            self.assertEqual(ctx2.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_STALE_FALLBACK_ATTEMPT", str(ctx2.exception))

            # Verify Attempt 2 is still intact & episode untouched
            self.assertEqual(
                conn.execute("select status from public.worker_fallback_attempts where attempt_id = %s", (a2["attempt_id"],)).fetchone()["status"],
                "claimed",
            )
            self.assertEqual(
                conn.execute("select status from public.episodes where id = %s", (ep_id,)).fetchone()["status"],
                "scripting",
            )

    # ------------------------------------------------------------------
    # 9. T15, T16, T22 — Server Policy Integrity & Fail-Closed
    # ------------------------------------------------------------------
    def test_09_t15_t16_t22_server_policy_integrity_and_fail_closed(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            job_id = self._create_failed_ai_text_job(conn, ep_id, "rohan")

            # T15/T22: Caller cannot pass lease_ttl <= nominal_http_budget_seconds (45s) or > 300s
            for bad_ttl in (10, 30, 45, 301):
                with self.assertRaises(pg_errors.InvalidParameterValue):
                    conn.execute(
                        "select public.studio_claim_manual_fallback(%s, 'idem-pol-00001', true, 'ceo:1', 'Bad TTL', %s)",
                        (job_id, bad_ttl),
                    )

            # T16: Missing policy row -> fail-closed FALLBACK_POLICY_NOT_CONFIGURED (0 mutations)
            conn.execute("delete from public.worker_fallback_policy where policy_key = 'manual_3tier'")
            with self.assertRaises(pg_errors.RaiseException) as ctx:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-pol-00002', true, 'ceo:1', 'No policy')",
                    (job_id,),
                )
            self.assertIn("FALLBACK_POLICY_NOT_CONFIGURED", str(ctx.exception))
            self.assertEqual(
                conn.execute("select fallback_count from public.worker_jobs where id = %s", (job_id,)).fetchone()["fallback_count"],
                0,
            )

    # ------------------------------------------------------------------
    # 10. Atomic Rollback & Agent-State ROW_COUNT = 1 Enforcement
    # ------------------------------------------------------------------
    def test_10_atomic_rollback_and_agent_state_row_count_enforcement(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            job_id = self._create_failed_ai_text_job(conn, ep_id, "tifa")
            a1 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-rb-000001', true, 'ceo:1', 'Rollback test') as r",
                (job_id,),
            ).fetchone()["r"]

            # 1) Domain failure (non-existent idea_id) rolls back episodes, worker_jobs, attempt, agent_states
            bad_dom = json.dumps(
                {
                    "agent_id": "tifa",
                    "hooks_json": [{"label": "A"}, {"label": "B"}, {"label": "C"}],
                    "selected_script": "Should rollback.",
                    "hook_score": 80,
                    "hype_score": 80,
                    "idea_id": "99999999-9999-4999-8999-999999999999",
                }
            )
            with self.assertRaises(pg_errors.NoDataFound):
                conn.execute(
                    "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-rb-000001', 'gemini', '{\"ok\":true}'::jsonb, %s::jsonb)",
                    (a1["attempt_id"], job_id, a1["fencing_token"], bad_dom),
                )
            self.assertEqual(
                conn.execute("select status from public.episodes where id = %s", (ep_id,)).fetchone()["status"],
                "researching",
            )
            self.assertEqual(
                conn.execute("select status from public.worker_jobs where id = %s", (job_id,)).fetchone()["status"],
                "failed",
            )
            self.assertEqual(
                conn.execute("select status from public.worker_fallback_attempts where attempt_id = %s", (a1["attempt_id"],)).fetchone()["status"],
                "claimed",
            )

            # 2) Agent moved to another episode (on lunavault) -> ROW_COUNT <> 1 rolls back ALL writes
            luna_ch = conn.execute("select id from public.channels where slug = 'lunavault'").fetchone()["id"]
            other_ep = conn.execute(
                "insert into public.episodes (channel_id, episode_number, status) values (%s, 99, 'draft') returning id",
                (luna_ch,),
            ).fetchone()["id"]
            conn.execute(
                "update public.agent_states set current_episode_id = %s where agent_id = 'tifa'",
                (other_ep,),
            )
            good_dom = json.dumps(
                {
                    "agent_id": "tifa",
                    "hooks_json": [{"label": "A"}, {"label": "B"}, {"label": "C"}],
                    "selected_script": "Must rollback due to agent mismatch.",
                    "hook_score": 85,
                    "hype_score": 85,
                }
            )
            with self.assertRaises(psycopg.ProgrammingError) as ctx:
                conn.execute(
                    "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, 'idem-rb-000001', 'gemini', '{\"ok\":true}'::jsonb, %s::jsonb)",
                    (a1["attempt_id"], job_id, a1["fencing_token"], good_dom),
                )
            self.assertEqual(ctx.exception.sqlstate, "P0409")
            self.assertIn("AI_TEXT_AGENT_STATE_MISMATCH", str(ctx.exception))
            self.assertEqual(
                conn.execute("select status from public.episodes where id = %s", (ep_id,)).fetchone()["status"],
                "researching",
            )
            self.assertEqual(
                conn.execute("select status from public.worker_jobs where id = %s", (job_id,)).fetchone()["status"],
                "failed",
            )

    # ------------------------------------------------------------------
    # 11. T14 & Parallel Concurrency / Deadlock Stress
    # ------------------------------------------------------------------
    def test_11_t14_parallel_double_claim_replay_complete_and_deadlock_stress(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            job_id = self._create_failed_ai_text_job(conn, ep_id, "rohan")

        # Part A: Two concurrent claims for the same job -> exact 1 succeeds, 1 CONFLICT_FALLBACK_IN_PROGRESS
        barrier = threading.Barrier(2, timeout=10)

        def _claim(key: str) -> tuple[str, Any]:
            with self._connect() as c:
                barrier.wait()
                try:
                    r = c.execute(
                        "select public.studio_claim_manual_fallback(%s, %s, true, 'ceo:race', 'Parallel claim') as r",
                        (job_id, key),
                    ).fetchone()["r"]
                    return ("ok", r)
                except Exception as exc:
                    return ("err", str(exc))

        with ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(_claim, "idem-race-0001")
            f2 = pool.submit(_claim, "idem-race-0002")
            outcomes = [f1.result(), f2.result()]

        oks = [o for o in outcomes if o[0] == "ok"]
        errs = [o for o in outcomes if o[0] == "err"]
        self.assertEqual(len(oks), 1, f"Expected 1 winner, got {outcomes}")
        self.assertEqual(len(errs), 1)
        self.assertIn("CONFLICT_FALLBACK_IN_PROGRESS", errs[0][1])
        winner = oks[0][1]

        # Part B (T14): Parallel complete + replay claim + sweeper + reset -> 0 deadlocks (40P01)
        dom = json.dumps({"agent_id": "rohan", "storyboard_json": [{"s": 1}, {"s": 2}, {"s": 3}]})
        barrier2 = threading.Barrier(4, timeout=10)

        def _run_complete() -> str:
            with self._connect() as c:
                barrier2.wait()
                c.execute(
                    "select public.studio_complete_manual_fallback_atomic(%s, %s, %s, %s, 'gemini', '{\"ok\":true}'::jsonb, %s::jsonb)",
                    (winner["attempt_id"], job_id, winner["fencing_token"], winner["idempotency_key"], dom),
                )
                return "completed"

        def _run_replay() -> str:
            with self._connect() as c:
                barrier2.wait()
                try:
                    r = c.execute(
                        "select public.studio_claim_manual_fallback(%s, %s, true, 'ceo:race', 'Parallel replay') as r",
                        (job_id, winner["idempotency_key"]),
                    ).fetchone()["r"]
                    return "replay_ok" if r.get("idempotent_replay") else "unexpected_new_claim"
                except psycopg.ProgrammingError as exc:
                    if exc.sqlstate == "P0409" and "CONFLICT_FALLBACK_IN_PROGRESS" in str(exc):
                        return "in_progress"
                    raise

        def _run_fb_sweeper() -> str:
            with self._connect() as c:
                barrier2.wait()
                c.execute("select public.studio_recover_stale_manual_fallbacks()")
                return "sweeper_ok"

        def _run_reset() -> str:
            with self._connect() as c:
                barrier2.wait()
                try:
                    c.execute("select public.studio_reset_agents_idle()")
                    return "reset_ok"
                except psycopg.ProgrammingError as exc:
                    if exc.sqlstate == "P0409":
                        return "reset_blocked"
                    raise

        with ThreadPoolExecutor(max_workers=4) as pool:
            futs = [
                pool.submit(_run_complete),
                pool.submit(_run_replay),
                pool.submit(_run_fb_sweeper),
                pool.submit(_run_reset),
            ]
            results = [f.result() for f in futs]
        self.assertEqual(results[0], "completed")
        self.assertIn(results[1], ("replay_ok", "in_progress"))
        self.assertEqual(results[2], "sweeper_ok")

        with self._connect() as conn:
            self.assertEqual(
                conn.execute("select fallback_count from public.worker_jobs where id = %s", (job_id,)).fetchone()["fallback_count"],
                1,
            )

    # ------------------------------------------------------------------
    # 12. M-01 Regression — Draining lazy recovery must NOT steal working agent_states from another job
    # ------------------------------------------------------------------
    def test_12_m01_draining_lazy_recovery_does_not_overwrite_active_light_job_agent_state(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            job_id = self._create_failed_ai_text_job(conn, ep_id, "nolan")
            a1 = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-m01-att01', true, 'ceo:1', 'Attempt 1') as r",
                (job_id,),
            ).fetchone()["r"]
            conn.execute(
                "select public.studio_mark_manual_fallback_running(%s, %s, %s, 'idem-m01-att01')",
                (a1["attempt_id"], job_id, a1["fencing_token"]),
            )
            # Enter draining (unconfirmed timeout -> sets agent_states('nolan') = 'error')
            f1 = conn.execute(
                "select public.studio_fail_manual_fallback_attempt(%s, %s, %s, 'idem-m01-att01', 'provider_timeout', 'Timed out', false) as r",
                (a1["attempt_id"], job_id, a1["fencing_token"]),
            ).fetchone()["r"]
            self.assertEqual(f1["status"], "draining")

            # Simulate an active light job (yt_dlp) on the same agent ('nolan') and episode setting state='working'
            conn.execute(
                """
                update public.agent_states
                set state = 'working', bubble_text = 'Mengambil transkrip referensi...', current_episode_id = %s
                where agent_id = 'nolan';
                """,
                (ep_id,),
            )

            # Advance drain_until past now()
            conn.execute(
                "update public.worker_fallback_attempts set drain_until = now() - interval '5 seconds' where attempt_id = %s",
                (a1["attempt_id"],),
            )

            # 1) Claim Attempt #2 MUST reject CONFLICT_AGENT_BUSY and leave light job's agent_states untouched
            with self.assertRaises(psycopg.ProgrammingError) as ctx:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-m01-att02', true, 'ceo:1', 'Attempt 2 while yt_dlp active')",
                    (job_id,),
                )
            self.assertEqual(ctx.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_AGENT_BUSY", str(ctx.exception))
            ag = conn.execute("select state, bubble_text from public.agent_states where agent_id = 'nolan'").fetchone()
            self.assertEqual(ag["state"], "working")
            self.assertEqual(ag["bubble_text"], "Mengambil transkrip referensi...")

            # 2) Sweeper recovers draining -> failed WITHOUT touching light job's working agent_states
            sw = conn.execute("select public.studio_recover_stale_manual_fallbacks() as r").fetchone()["r"]
            self.assertEqual(sw["recovered_draining_count"], 1)
            self.assertEqual(
                conn.execute("select status from public.worker_fallback_attempts where attempt_id = %s", (a1["attempt_id"],)).fetchone()["status"],
                "failed",
            )
            self.assertEqual(
                conn.execute("select state from public.agent_states where agent_id = 'nolan'").fetchone()["state"],
                "working",
            )

            # 3) Subsequent claim STILL rejected with CONFLICT_AGENT_BUSY while light job is working
            with self.assertRaises(psycopg.ProgrammingError) as ctx2:
                conn.execute(
                    "select public.studio_claim_manual_fallback(%s, 'idem-m01-att02', true, 'ceo:1', 'Attempt 2 still busy')",
                    (job_id,),
                )
            self.assertEqual(ctx2.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_AGENT_BUSY", str(ctx2.exception))
            self.assertEqual(
                conn.execute("select state from public.agent_states where agent_id = 'nolan'").fetchone()["state"],
                "working",
            )

    # ------------------------------------------------------------------
    # 13. M-02 Regression — Fail RPC enforces job.status='failed' & locked_by IS NULL, preserves valid replay
    # ------------------------------------------------------------------
    def test_13_m02_fail_rpc_enforces_job_status_and_locked_by_while_preserving_valid_replay(self) -> None:
        _, ep_id = self._reset_state()
        with self._connect() as conn:
            # Case A: Job status changed away from 'failed' -> non-replay fail MUST reject P0409 with 0 mutations
            job_a = self._create_failed_ai_text_job(conn, ep_id, "rohan")
            att_a = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-m02-caseA', true, 'ceo:1', 'M-02 Case A') as r",
                (job_a,),
            ).fetchone()["r"]
            conn.execute(
                "select public.studio_mark_manual_fallback_running(%s, %s, %s, 'idem-m02-caseA')",
                (att_a["attempt_id"], job_a, att_a["fencing_token"]),
            )
            conn.execute("update public.worker_jobs set status = 'cancelled' where id = %s", (job_a,))

            with self.assertRaises(psycopg.ProgrammingError) as ctx_a:
                conn.execute(
                    "select public.studio_fail_manual_fallback_attempt(%s, %s, %s, 'idem-m02-caseA', 'validation_failed', 'Should reject', true)",
                    (att_a["attempt_id"], job_a, att_a["fencing_token"]),
                )
            self.assertEqual(ctx_a.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_STALE_FALLBACK_ATTEMPT", str(ctx_a.exception))
            self.assertEqual(
                conn.execute("select status from public.worker_fallback_attempts where attempt_id = %s", (att_a["attempt_id"],)).fetchone()["status"],
                "running",
            )
            self.assertEqual(
                conn.execute("select state from public.agent_states where agent_id = 'rohan'").fetchone()["state"],
                "working",
            )

            # Case B: locked_by IS NOT NULL -> non-replay fail MUST reject P0409 with 0 mutations
            _, ep_b = self._reset_state()
            job_b = self._create_failed_ai_text_job(conn, ep_b, "rohan")
            att_b = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-m02-caseB', true, 'ceo:1', 'M-02 Case B') as r",
                (job_b,),
            ).fetchone()["r"]
            conn.execute("update public.worker_jobs set locked_by = 'worker-ghost' where id = %s", (job_b,))

            with self.assertRaises(psycopg.ProgrammingError) as ctx_b:
                conn.execute(
                    "select public.studio_fail_manual_fallback_attempt(%s, %s, %s, 'idem-m02-caseB', 'validation_failed', 'Should reject locked', true)",
                    (att_b["attempt_id"], job_b, att_b["fencing_token"]),
                )
            self.assertEqual(ctx_b.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_STALE_FALLBACK_ATTEMPT", str(ctx_b.exception))
            self.assertEqual(
                conn.execute("select status from public.worker_fallback_attempts where attempt_id = %s", (att_b["attempt_id"],)).fetchone()["status"],
                "claimed",
            )
            self.assertEqual(
                conn.execute("select state from public.agent_states where agent_id = 'rohan'").fetchone()["state"],
                "working",
            )

            # Case C: Valid idempotent replay STILL succeeds even if worker_jobs later reaches a terminal status
            _, ep_c = self._reset_state()
            job_c = self._create_failed_ai_text_job(conn, ep_c, "rohan")
            att_c = conn.execute(
                "select public.studio_claim_manual_fallback(%s, 'idem-m02-caseC', true, 'ceo:1', 'M-02 Case C') as r",
                (job_c,),
            ).fetchone()["r"]
            f_first = conn.execute(
                "select public.studio_fail_manual_fallback_attempt(%s, %s, %s, 'idem-m02-caseC', 'validation_failed', 'Initial fail', true) as r",
                (att_c["attempt_id"], job_c, att_c["fencing_token"]),
            ).fetchone()["r"]
            self.assertFalse(f_first["idempotent_replay"])
            self.assertEqual(f_first["status"], "failed")

            conn.execute("update public.worker_jobs set status = 'cancelled' where id = %s", (job_c,))
            f_replay = conn.execute(
                "select public.studio_fail_manual_fallback_attempt(%s, %s, %s, 'idem-m02-caseC', 'validation_failed', 'Replay after cancel', true) as r",
                (att_c["attempt_id"], job_c, att_c["fencing_token"]),
            ).fetchone()["r"]
            self.assertTrue(f_replay["idempotent_replay"])
            self.assertEqual(f_replay["status"], "failed")


if __name__ == "__main__":
    unittest.main()
