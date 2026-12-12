"""Offline static SQL contract tests for Milestone 3.5D Stage 1 Migration 008.

Verifies `supabase/migrations/20261212000200_curiohouse_manual_fallback_governance.sql`
and cross-layer T17 router timeout parity without touching any remote database.
Live PostgreSQL 16 execution tests reside in `worker/tests/test_migration_008_live_pg.py`.
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATION_008_PATH = (
    REPO_ROOT
    / "supabase"
    / "migrations"
    / "20261212000200_curiohouse_manual_fallback_governance.sql"
)
ROUTER_TS_PATH = REPO_ROOT / "web" / "src" / "lib" / "ai" / "router.ts"
AI_TYPES_TS_PATH = REPO_ROOT / "web" / "src" / "lib" / "ai" / "types.ts"


class TestMigration008StaticContracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.sql = MIGRATION_008_PATH.read_text(encoding="utf-8")
        cls.sql_lower = cls.sql.lower()

    def test_migration_008_exists_and_has_balanced_dollar_quotes(self) -> None:
        self.assertTrue(MIGRATION_008_PATH.is_file())
        self.assertEqual(self.sql.count("$$") % 2, 0)

    def test_strictly_additive_zero_destructive_ddl(self) -> None:
        sql_no_comments = "\n".join(
            line.split("--", 1)[0] for line in self.sql_lower.splitlines()
        )
        for forbidden in (
            "drop table",
            "drop column",
            "drop function",
            "truncate ",
            "delete from ",
            " cascade",
        ):
            self.assertNotIn(
                forbidden,
                sql_no_comments,
                f"Migration 008 must not contain destructive DDL: {forbidden!r}",
            )

    def test_defines_exact_six_approved_rpcs_without_redefining_prior_migrations(self) -> None:
        defined_fns = re.findall(
            r"create\s+or\s+replace\s+function\s+public\.([a-z0-9_]+)\s*\(",
            self.sql_lower,
        )
        self.assertEqual(
            defined_fns,
            [
                "studio_claim_manual_fallback",
                "studio_mark_manual_fallback_running",
                "studio_renew_manual_fallback_lease",
                "studio_complete_manual_fallback_atomic",
                "studio_fail_manual_fallback_attempt",
                "studio_recover_stale_manual_fallbacks",
            ],
        )

    def test_all_functions_use_security_invoker_fixed_search_path_and_service_role_only(self) -> None:
        blocks = re.split(r"create\s+or\s+replace\s+function\s+public\.", self.sql_lower)[1:]
        self.assertEqual(len(blocks), 6)
        for blk in blocks:
            self.assertIn("security invoker", blk)
            self.assertNotIn("security definer", blk)
            self.assertIn("set search_path = pg_catalog, public", blk)

        for sig in (
            "public.studio_claim_manual_fallback(uuid, text, boolean, text, text, integer)",
            "public.studio_mark_manual_fallback_running(uuid, uuid, bigint, text)",
            "public.studio_renew_manual_fallback_lease(uuid, uuid, bigint, integer)",
            "public.studio_complete_manual_fallback_atomic(uuid, uuid, bigint, text, text, jsonb, jsonb)",
            "public.studio_fail_manual_fallback_attempt(uuid, uuid, bigint, text, text, text, boolean)",
            "public.studio_recover_stale_manual_fallbacks()",
        ):
            self.assertIn(f"revoke all on function {sig}\n  from public, anon, authenticated;", self.sql_lower)
            self.assertIn(f"grant execute on function {sig}\n  to service_role;", self.sql_lower)

    def test_policy_table_read_only_for_service_role_and_attempts_no_delete_grant(self) -> None:
        self.assertIn("alter table public.worker_fallback_policy enable row level security;", self.sql_lower)
        self.assertIn(
            "revoke all on table public.worker_fallback_policy\n  from public, anon, authenticated;",
            self.sql_lower,
        )
        self.assertIn(
            "grant select on table public.worker_fallback_policy\n  to service_role;",
            self.sql_lower,
        )
        self.assertNotIn("insert on table public.worker_fallback_policy", self.sql_lower)
        self.assertNotIn("update on table public.worker_fallback_policy", self.sql_lower)
        self.assertNotIn("delete on table public.worker_fallback_policy", self.sql_lower)

        self.assertIn("alter table public.worker_fallback_attempts enable row level security;", self.sql_lower)
        self.assertIn(
            "revoke all on table public.worker_fallback_attempts\n  from public, anon, authenticated;",
            self.sql_lower,
        )
        self.assertIn(
            "grant select, insert, update on table public.worker_fallback_attempts\n  to service_role;",
            self.sql_lower,
        )
        self.assertNotIn("delete on table public.worker_fallback_attempts", self.sql_lower)

        # Partial unique index covers claimed, running, AND draining
        self.assertIn("where status in ('claimed', 'running', 'draining')", self.sql_lower)

    def test_t17_actual_router_duration_parity_with_server_policy(self) -> None:
        router_src = ROUTER_TS_PATH.read_text(encoding="utf-8")
        types_src = AI_TYPES_TS_PATH.read_text(encoding="utf-8")

        m_timeout = re.search(r"DEFAULT_AI_TIMEOUT_MS\s*=\s*([0-9_]+)", router_src)
        self.assertIsNotNone(m_timeout, "DEFAULT_AI_TIMEOUT_MS not found in router.ts")
        assert m_timeout is not None
        router_timeout_sec = int(m_timeout.group(1).replace("_", "")) // 1000

        m_order = re.search(
            r"AI_PROVIDER_ORDER\s*:\s*readonly\s+AiProviderName\[\]\s*=\s*\[([^\]]+)\]",
            types_src,
            re.DOTALL,
        )
        self.assertIsNotNone(m_order, "AI_PROVIDER_ORDER not found in types.ts")
        assert m_order is not None
        providers = re.findall(r'"(gemini|groq|openrouter)"', m_order.group(1))
        self.assertEqual(providers, ["gemini", "groq", "openrouter"])

        m_seed = re.search(
            r"values\s*\(\s*'manual_3tier'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)",
            self.sql_lower,
        )
        self.assertIsNotNone(m_seed, "manual_3tier policy seed not found in Migration 008")
        assert m_seed is not None
        per_provider_sec, provider_count, default_lease_ttl, grace_sec = (
            int(m_seed.group(1)),
            int(m_seed.group(2)),
            int(m_seed.group(3)),
            int(m_seed.group(4)),
        )

        self.assertEqual(per_provider_sec, router_timeout_sec)
        self.assertEqual(provider_count, len(providers))
        self.assertEqual(per_provider_sec * provider_count, 45)
        self.assertEqual(default_lease_ttl, 120)
        self.assertEqual(grace_sec, 30)
        self.assertGreater(default_lease_ttl, per_provider_sec * provider_count)

    def test_f008_06_claim_idempotency_checked_before_job_failed_eligibility_and_lock_order(self) -> None:
        fn_start = self.sql_lower.index("create or replace function public.studio_claim_manual_fallback(")
        fn_end = self.sql_lower.index("create or replace function public.studio_mark_manual_fallback_running(")
        fn_body = self.sql_lower[fn_start:fn_end]

        # Lock order: L0 -> L2 -> L3 -> L3b -> L4
        pos_l0 = fn_body.index("perform public.studio_acquire_worker_reset_lock()")
        pos_l2 = fn_body.index("for no key update of e")
        pos_l3 = fn_body.index("from public.worker_jobs\n  where id = p_job_id\n  for update")
        pos_l3b = fn_body.index("from public.worker_fallback_attempts\n  where job_id = v_job.id\n  order by attempt_number asc\n  for update")
        pos_l4 = fn_body.index("from public.agent_states\n  where agent_id = v_agent_id\n  for update")
        self.assertLess(pos_l0, pos_l2)
        self.assertLess(pos_l2, pos_l3)
        self.assertLess(pos_l3, pos_l3b)
        self.assertLess(pos_l3b, pos_l4)

        # F-008-06: idempotency lookup MUST occur before `if v_job.status <> 'failed'`
        pos_idem = fn_body.index("and idempotency_key = v_idempotency_key")
        pos_elig = fn_body.index("if v_job.status <> 'failed' or v_job.locked_by is not null")
        self.assertLess(pos_idem, pos_elig)

    def test_complete_and_fail_enforce_lock_order_and_agent_row_count(self) -> None:
        for fn_name in (
            "studio_complete_manual_fallback_atomic",
            "studio_fail_manual_fallback_attempt",
        ):
            start = self.sql_lower.index(f"create or replace function public.{fn_name}(")
            end = self.sql_lower.index("$$;", start)
            body = self.sql_lower[start:end]

            pos_l2 = body.index("for no key update of e")
            pos_l3 = body.index("from public.worker_jobs\n  where id = p_job_id\n    and job_type = 'ai_text'\n  for update")
            pos_l3b = body.index("from public.worker_fallback_attempts\n  where attempt_id = p_attempt_id")
            pos_l4 = body.index("from public.agent_states\n  where agent_id = v_agent_id\n  for update")
            self.assertLess(pos_l2, pos_l3)
            self.assertLess(pos_l3, pos_l3b)
            self.assertLess(pos_l3b, pos_l4)
            self.assertIn("if v_agent_updated <> 1 then", body)


if __name__ == "__main__":
    unittest.main()
