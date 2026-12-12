"""Offline static SQL contract tests for Milestone 3.5C Step 3A Migration 007.

Verifies `supabase/migrations/20261212000100_curiohouse_ai_text_atomic_complete_and_presence.sql`
without touching any remote database. Live PostgreSQL 16 execution tests reside
in `worker/tests/test_migration_007_live_pg.py`.
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATION_007_PATH = (
    REPO_ROOT
    / "supabase"
    / "migrations"
    / "20261212000100_curiohouse_ai_text_atomic_complete_and_presence.sql"
)


class TestMigration007StaticContracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.sql = MIGRATION_007_PATH.read_text(encoding="utf-8")
        cls.sql_lower = cls.sql.lower()

    def test_migration_007_exists_and_has_balanced_dollar_quotes(self) -> None:
        self.assertTrue(MIGRATION_007_PATH.is_file())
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
                f"Migration 007 must not contain destructive DDL: {forbidden!r}",
            )

    def test_does_not_redefine_migration_006_rpcs(self) -> None:
        defined_fns = re.findall(
            r"create\s+or\s+replace\s+function\s+public\.([a-z0-9_]+)\s*\(",
            self.sql_lower,
        )
        self.assertEqual(
            defined_fns,
            [
                "worker_report_presence",
                "worker_get_presence_status",
                "worker_complete_ai_text_job_atomic",
            ],
        )

    def test_all_functions_use_security_invoker_fixed_search_path_and_service_role_only(self) -> None:
        blocks = re.split(r"create\s+or\s+replace\s+function\s+public\.", self.sql_lower)[1:]
        self.assertEqual(len(blocks), 3)
        for blk in blocks:
            self.assertIn("security invoker", blk)
            self.assertNotIn("security definer", blk)
            self.assertIn("set search_path = pg_catalog, public", blk)

        for sig in (
            "public.worker_report_presence(text, text, boolean)",
            "public.worker_get_presence_status(text, integer)",
            "public.worker_complete_ai_text_job_atomic(uuid, text, bigint, jsonb, jsonb, boolean, text, text)",
        ):
            self.assertIn(f"revoke all on function {sig}\n  from public, anon, authenticated;", self.sql_lower)
            self.assertIn(f"grant execute on function {sig}\n  to service_role;", self.sql_lower)

    def test_worker_presence_rls_and_no_delete_grant(self) -> None:
        self.assertIn("alter table public.worker_presence enable row level security;", self.sql_lower)
        self.assertIn("revoke all on table public.worker_presence\n  from public, anon, authenticated;", self.sql_lower)
        self.assertIn("grant select, insert, update on table public.worker_presence\n  to service_role;", self.sql_lower)
        self.assertNotIn("delete on table public.worker_presence", self.sql_lower)

    def test_atomic_complete_lock_order_expiry_stop_confirm_and_agent_row_count(self) -> None:
        fn_start = self.sql_lower.index("create or replace function public.worker_complete_ai_text_job_atomic(")
        fn_body = self.sql_lower[fn_start:]

        # Lock order L1 -> L2 -> L3 -> L4
        pos_l1 = fn_body.index("from public.worker_resource_leases")
        pos_l2 = fn_body.index("for no key update of e")
        pos_l3 = fn_body.index("from public.worker_jobs\n  where id = p_job_id\n    and job_type = 'ai_text'\n  for update")
        pos_l4 = fn_body.index("update public.agent_states")
        self.assertLess(pos_l1, pos_l2)
        self.assertLess(pos_l2, pos_l3)
        self.assertLess(pos_l3, pos_l4)

        # Must reject p_process_confirmed_stopped != true, expired lease, and agent row_count != 1
        self.assertIn("conflict_process_stop_confirmation_required", fn_body)
        self.assertIn("v_lease.lease_expires_at < now()", fn_body)
        self.assertIn("if v_agent_updated <> 1 then", fn_body)
        self.assertIn("on conflict (channel_id, lower(trim(title))) do nothing", fn_body)


if __name__ == "__main__":
    unittest.main()
