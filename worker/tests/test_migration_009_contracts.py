"""Offline static & semantic SQL contract tests for Increment 3.6M-C2 Migration 009.

Verifies `supabase/migrations/20261218000100_episode_dialogue_turns_handoff.sql`
against Migration 007 (`worker_complete_ai_text_job_atomic`) and Migration 008
(`studio_complete_manual_fallback_atomic`) without touching any remote database.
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
MIGRATION_008_PATH = (
    REPO_ROOT
    / "supabase"
    / "migrations"
    / "20261212000200_curiohouse_manual_fallback_governance.sql"
)
MIGRATION_009_PATH = (
    REPO_ROOT
    / "supabase"
    / "migrations"
    / "20261218000100_episode_dialogue_turns_handoff.sql"
)


def _extract_function_sql(sql_text: str, fn_name: str) -> str:
    marker = f"create or replace function public.{fn_name}("
    start = sql_text.lower().index(marker)
    end = sql_text.index("$$;", start) + 3
    return sql_text[start:end]


def _extract_tifa_dialogue_block(fn_sql_lower: str) -> str:
    start = fn_sql_lower.index("-- resolve channel slug to enforce strict distriklol-only persistence")
    end = fn_sql_lower.index("where id = v_ep.id;", start) + len("where id = v_ep.id;")
    return fn_sql_lower[start:end].strip()


class TestMigration009Contracts(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.sql = MIGRATION_009_PATH.read_text(encoding="utf-8")
        cls.sql_lower = cls.sql.lower()
        cls.worker_fn = _extract_function_sql(
            cls.sql, "worker_complete_ai_text_job_atomic"
        )
        cls.worker_fn_lower = cls.worker_fn.lower()
        cls.fallback_fn = _extract_function_sql(
            cls.sql, "studio_complete_manual_fallback_atomic"
        )
        cls.fallback_fn_lower = cls.fallback_fn.lower()

    def test_01_migration_009_exists_and_has_balanced_dollar_quotes(self) -> None:
        self.assertTrue(MIGRATION_009_PATH.is_file())
        self.assertEqual(self.sql.count("$$") % 2, 0)

    def test_02_strictly_additive_zero_destructive_ddl(self) -> None:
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
                f"Migration 009 must not contain destructive DDL: {forbidden!r}",
            )

    def test_03_adds_nullable_dialogue_turns_json_without_default_array(self) -> None:
        self.assertIn("alter table public.episodes", self.sql_lower)
        self.assertIn(
            "add column if not exists dialogue_turns_json jsonb", self.sql_lower
        )
        self.assertIn(
            "check (dialogue_turns_json is null or jsonb_typeof(dialogue_turns_json) = 'array')",
            self.sql_lower,
        )
        col_stmt = self.sql_lower.split("comment on column")[0]
        self.assertNotIn("not null", col_stmt)
        self.assertNotIn("default '[]'", col_stmt)

    def test_04_defines_exact_two_rpcs_with_preserved_signatures_and_grants(self) -> None:
        defined_fns = re.findall(
            r"create\s+or\s+replace\s+function\s+public\.([a-z0-9_]+)\s*\(",
            self.sql_lower,
        )
        self.assertEqual(
            defined_fns,
            [
                "worker_complete_ai_text_job_atomic",
                "studio_complete_manual_fallback_atomic",
            ],
        )

        expected_sigs = (
            (
                self.worker_fn_lower,
                "public.worker_complete_ai_text_job_atomic"
                "(uuid, text, bigint, jsonb, jsonb, boolean, text, text)",
            ),
            (
                self.fallback_fn_lower,
                "public.studio_complete_manual_fallback_atomic"
                "(uuid, uuid, bigint, text, text, jsonb, jsonb)",
            ),
        )
        for fn_lower, sig in expected_sigs:
            self.assertIn("returns jsonb", fn_lower)
            self.assertIn("language plpgsql", fn_lower)
            self.assertIn("security invoker", fn_lower)
            self.assertNotIn("security definer", fn_lower)
            self.assertIn("set search_path = pg_catalog, public", fn_lower)
            self.assertIn(
                f"revoke all on function {sig}\n  from public, anon, authenticated;",
                self.sql_lower,
            )
            self.assertIn(
                f"grant execute on function {sig}\n  to service_role;",
                self.sql_lower,
            )

    def test_05_worker_rpc_preserves_lock_order_l1_l2_l3_l4_and_ownership_guards(self) -> None:
        fn = self.worker_fn_lower
        pos_l1 = fn.index("from public.worker_resource_leases")
        pos_l2 = fn.index("for no key update of e")
        pos_l3 = fn.index(
            "from public.worker_jobs\n  where id = p_job_id\n    and job_type = 'ai_text'\n  for update"
        )
        pos_l4 = fn.index("update public.agent_states")
        self.assertLess(pos_l1, pos_l2)
        self.assertLess(pos_l2, pos_l3)
        self.assertLess(pos_l3, pos_l4)
        self.assertIn("conflict_process_stop_confirmation_required", fn)
        self.assertIn("conflict_stale_fencing_token", fn)
        self.assertIn("v_lease.lease_expires_at < now()", fn)

    def test_06_manual_fallback_rpc_preserves_lock_order_l2_l3_l3b_l4_and_ownership_guards(self) -> None:
        fn = self.fallback_fn_lower
        pos_l2 = fn.index("for no key update of e")
        pos_l3 = fn.index(
            "from public.worker_jobs\n  where id = p_job_id\n    and job_type = 'ai_text'\n  for update"
        )
        pos_l3b = fn.index(
            "from public.worker_fallback_attempts\n  where attempt_id = p_attempt_id\n    and job_id = p_job_id\n  for update"
        )
        pos_l4 = fn.index("from public.agent_states\n  where agent_id = v_agent_id\n  for update")
        self.assertLess(pos_l2, pos_l3)
        self.assertLess(pos_l3, pos_l3b)
        self.assertLess(pos_l3b, pos_l4)
        self.assertIn("conflict_stale_fallback_attempt", fn)
        self.assertIn("v_attempt.fencing_token is distinct from p_fencing_token", fn)
        self.assertIn("v_attempt.idempotency_key is distinct from v_idempotency_key", fn)
        self.assertIn("v_attempt.lease_expires_at < v_now", fn)
        self.assertIn("ai_text_agent_state_mismatch", fn)

    def test_07_hardened_json_string_type_checks_and_channel_speaker_rules_in_both_rpcs(self) -> None:
        for label, fn in (
            ("worker_complete_ai_text_job_atomic", self.worker_fn_lower),
            ("studio_complete_manual_fallback_atomic", self.fallback_fn_lower),
        ):
            block = _extract_tifa_dialogue_block(fn)

            # Strict `IS DISTINCT FROM` JSON type validation (never `<> 'string'`)
            self.assertNotIn("<> 'string'", block, f"{label} must not use <> 'string'")
            self.assertIn("jsonb_typeof(v_dialogue_turns_raw) is distinct from 'null'", block)
            self.assertIn("jsonb_typeof(v_dialogue_turns_raw) is distinct from 'array'", block)
            self.assertIn("jsonb_array_length(v_dialogue_turns_raw) < 1", block)
            self.assertIn("jsonb_typeof(v_turn_elem) is distinct from 'object'", block)
            self.assertIn("jsonb_typeof(v_turn_elem->'speaker') is distinct from 'string'", block)
            self.assertIn("jsonb_typeof(v_turn_elem->'text') is distinct from 'string'", block)

            # Strict channel restriction (`distriklol` only) + LunaVault NULL isolation
            self.assertIn("from public.channels c", block)
            self.assertIn("if v_channel_slug = 'distriklol' then", block)
            self.assertIn("else\n          -- lunavault", block)

            # Strict canonical speaker allowlist + non-empty trimmed text + zero Kiko fallback
            self.assertIn(
                "v_turn_speaker not in ('kiko', 'pak_kumis', 'bara', 'narrator')",
                block,
            )
            self.assertIn("or length(v_turn_text) = 0 then", block)
            self.assertNotIn("coalesce(v_turn_speaker, 'kiko')", block)

            # Atomic update of selected_script and dialogue_turns_json together
            self.assertIn(
                "selected_script = v_selected_script,\n      dialogue_turns_json = v_dialogue_turns_json,",
                block,
            )

    def test_08_both_rpcs_share_identical_tifa_dialogue_handoff_block(self) -> None:
        worker_block = _extract_tifa_dialogue_block(self.worker_fn_lower)
        fallback_block = _extract_tifa_dialogue_block(self.fallback_fn_lower)
        self.assertEqual(
            worker_block,
            fallback_block,
            "worker_complete_ai_text_job_atomic and studio_complete_manual_fallback_atomic "
            "must enforce identical Tifa dialogue_turns_json validation and persistence.",
        )

    def test_09_manual_fallback_revision_clears_stale_dialogue_turns_when_payload_has_no_metadata(self) -> None:
        """Semantic contract check for revision stale-metadata protection on manual fallback."""
        block = _extract_tifa_dialogue_block(self.fallback_fn_lower)

        # 1. `v_dialogue_turns_json` MUST be explicitly reset to NULL BEFORE optional payload inspection
        pos_reset = block.index("v_dialogue_turns_json := null;")
        pos_if_key = block.index("if p_domain_payload_json ? 'dialogue_turns_json' then")
        pos_update = block.index("update public.episodes")
        pos_assign_col = block.index("dialogue_turns_json = v_dialogue_turns_json,")

        self.assertLess(pos_reset, pos_if_key)
        self.assertLess(pos_if_key, pos_update)
        self.assertLess(pos_update, pos_assign_col)

        # 2. All validation raises MUST occur BEFORE `update public.episodes` (no partial update)
        last_raise = block.rindex("raise exception 'invalid_domain_payload'")
        self.assertLess(last_raise, pos_update)

        # 3. `dialogue_turns_json` must NEVER use `coalesce(v_dialogue_turns_json, dialogue_turns_json)`
        # which would preserve stale metadata from a prior revision!
        self.assertNotIn("coalesce(v_dialogue_turns_json", block)

    def test_10_non_tifa_branches_unchanged_against_migration_007_and_008(self) -> None:
        m7_fn = _extract_function_sql(
            MIGRATION_007_PATH.read_text(encoding="utf-8"),
            "worker_complete_ai_text_job_atomic",
        )
        m8_fn = _extract_function_sql(
            MIGRATION_008_PATH.read_text(encoding="utf-8"),
            "studio_complete_manual_fallback_atomic",
        )

        # Verify Rohan & Evelyn branches remain byte-for-byte identical to baselines
        for baseline_fn, updated_fn, label in (
            (m7_fn, self.worker_fn, "worker_complete_ai_text_job_atomic"),
            (m8_fn, self.fallback_fn, "studio_complete_manual_fallback_atomic"),
        ):
            base_tail = baseline_fn[baseline_fn.index("elsif v_agent_id = 'rohan' then") :]
            upd_tail = updated_fn[updated_fn.index("elsif v_agent_id = 'rohan' then") :]
            self.assertEqual(
                base_tail,
                upd_tail,
                f"Non-Tifa post-Tifa logic in {label} must remain unchanged.",
            )


if __name__ == "__main__":
    unittest.main()
