"""Static SQL contract tests for Migration 010 — Durable Render Composition Pinning (Inc 3.6M-F-C.2-B)."""

from __future__ import annotations

import re
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIGRATION_010_PATH = (
    REPO_ROOT
    / "supabase"
    / "migrations"
    / "20261219000100_durable_render_composition_pinning.sql"
)


class TestMigration010Contracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.sql = MIGRATION_010_PATH.read_text(encoding="utf-8")
        cls.lower = cls.sql.lower()

    def test_01_file_exists_and_balanced_dollar_quotes(self) -> None:
        self.assertTrue(MIGRATION_010_PATH.is_file())
        self.assertEqual(self.sql.count("$$") % 2, 0)

    def test_02_strictly_additive_nullable_column_no_backfill(self) -> None:
        self.assertIn("alter table public.worker_jobs", self.lower)
        self.assertIn("add column if not exists composition_id text;", self.lower)
        # Must not drop tables/columns or backfill historical rows
        self.assertNotRegex(self.lower, r"\bdrop\s+table\b")
        self.assertNotRegex(self.lower, r"\bdrop\s+column\b")
        self.assertNotRegex(self.lower, r"\btruncate\b")
        # Must not touch Migration 009's dialogue_turns_json
        self.assertNotIn("worker_complete_ai_text_job_atomic", self.lower)
        self.assertNotIn("studio_complete_manual_fallback_atomic", self.lower)

    def test_03_check_constraints_allowlist_and_render_only(self) -> None:
        self.assertIn("worker_jobs_composition_id_check", self.lower)
        self.assertIn("worker_jobs_composition_id_render_only_check", self.lower)
        self.assertIn("'Distriklol', 'DistriklolHybrid25D', 'LunaVaultComposition'", self.sql)
        self.assertIn("job_type = 'render' or composition_id is null", self.lower)

    def test_04_replaces_3arg_overload_cleanly_with_4arg_default_false(self) -> None:
        self.assertIn(
            "drop function if exists public.worker_claim_heavy_job(text, text[], integer);",
            self.lower,
        )
        self.assertIn("p_distriklol_hybrid25d_enabled boolean default false", self.lower)
        self.assertIn("coalesce(composition_id, v_resolved_composition_id)", self.lower)
        self.assertIn("'composition_id', v_updated.composition_id", self.lower)

    def test_05_preserves_security_search_path_grants_and_lock_order(self) -> None:
        self.assertIn("security invoker", self.lower)
        self.assertIn("set search_path = pg_catalog, public", self.lower)
        self.assertIn(
            "revoke all on function public.worker_claim_heavy_job(text, text[], integer, boolean)",
            self.lower,
        )
        self.assertIn(
            "grant execute on function public.worker_claim_heavy_job(text, text[], integer, boolean)",
            self.lower,
        )
        # Lock hierarchy L1 -> L2 -> L3 -> L4 preserved
        idx_l1 = self.lower.index("from public.worker_resource_leases")
        idx_l2 = self.lower.index("for no key update of e skip locked")
        idx_l3 = self.lower.index("for update skip locked")
        idx_l4 = self.lower.index("update public.agent_states")
        self.assertTrue(idx_l1 < idx_l2 < idx_l3 < idx_l4)
        # Fail-closed error codes
        self.assertIn("INVALID_PINNED_COMPOSITION", self.sql)
        self.assertIn("INVALID_HYBRID25D_FLAG", self.sql)


if __name__ == "__main__":
    unittest.main()
