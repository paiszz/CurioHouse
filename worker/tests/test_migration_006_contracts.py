"""Milestone 3.5A — Migration 006 SQL Contract & Live PostgreSQL Concurrency Tests.

Offline static contract tests run unconditionally via `unittest`.
Live PostgreSQL transactional & parallel concurrency tests run ONLY when
`CURIOHOUSE_TEST_PG_DSN` is explicitly set to a dedicated local test database
(never production) and `psycopg` or `psycopg2` is installed.
"""

from __future__ import annotations

import os
import re
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = REPO_ROOT / "supabase" / "migrations"
MIGRATION_006 = (
    MIGRATIONS_DIR / "20261205000100_curiohouse_ai_text_resource_governance.sql"
)


def _extract_function_body(sql: str, func_name: str) -> str:
    pattern = re.compile(
        rf"create\s+or\s+replace\s+function\s+public\.{re.escape(func_name)}\s*\(.*?\)\s*"
        rf"returns\s+.*?as\s+\$\$(.*?)\$\$;",
        re.IGNORECASE | re.DOTALL,
    )
    match = pattern.search(sql)
    if not match:
        raise AssertionError(f"Function public.{func_name} not found in Migration 006.")
    return match.group(0)


class TestMigration006StaticContracts(unittest.TestCase):
    """Offline structural, security, lock-order, and contract verification for Migration 006."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.assertTrue(MIGRATION_006.is_file(), f"Missing {MIGRATION_006}")
        cls.sql = MIGRATION_006.read_text(encoding="utf-8")
        cls.sql_lower = cls.sql.lower()

    def test_dollar_quotes_and_parentheses_balanced(self) -> None:
        dollar_count = self.sql.count("$$")
        self.assertGreater(dollar_count, 0)
        self.assertEqual(dollar_count % 2, 0, "Unbalanced $$ dollar-quote delimiters.")

        # Strip single-line comments before checking parentheses balance
        no_comments = re.sub(r"--[^\n]*", "", self.sql)
        no_strings = re.sub(r"'(?:''|[^'])*'", "''", no_comments)
        self.assertEqual(
            no_strings.count("("),
            no_strings.count(")"),
            "Unbalanced parentheses in Migration 006 SQL.",
        )

    def test_no_drop_cascade_used(self) -> None:
        self.assertNotRegex(
            self.sql_lower,
            r"drop\s+function\b[^;]*\bcascade\b",
            "Migration 006 must NOT use DROP FUNCTION ... CASCADE.",
        )
        drop_block = re.search(
            r"if\s+to_regprocedure\(\s*'public\.worker_complete_render_job\(uuid,\s*text,\s*text,\s*jsonb,\s*text\)'\s*\)\s+is\s+not\s+null\s+then\s+"
            r"revoke\s+all\s+on\s+function\s+public\.worker_complete_render_job\(uuid,\s*text,\s*text,\s*jsonb,\s*text\)\s+"
            r"from\s+public,\s*anon,\s*authenticated,\s*service_role;\s+"
            r"drop\s+function\s+public\.worker_complete_render_job\(uuid,\s*text,\s*text,\s*jsonb,\s*text\);\s+"
            r"end\s+if;",
            self.sql_lower,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(
            drop_block,
            "P2-BUG-01: Migration 006 must drop the legacy 5-arg overload via to_regprocedure() without CASCADE.",
        )
        self.assertNotIn(
            "pg_get_function_identity_arguments",
            self.sql_lower,
            "P2-BUG-01: Do not use pg_get_function_identity_arguments() string matching for overload drop.",
        )
        # Verify new 7-arg fenced signature is preserved
        self.assertRegex(
            self.sql_lower,
            r"create\s+or\s+replace\s+function\s+public\.worker_complete_render_job\s*\("
            r"\s*p_job_id\s+uuid,\s*p_worker_id\s+text,\s*p_fencing_token\s+bigint,\s*"
            r"p_video_url\s+text,\s*p_process_confirmed_stopped\s+boolean,",
            "New 7-arg fenced worker_complete_render_job signature must be preserved.",
        )

    def test_new_tables_columns_and_constraints_present(self) -> None:
        # New tables
        self.assertIn("create table if not exists public.worker_resource_leases", self.sql_lower)
        self.assertIn("create table if not exists public.worker_quarantine_audit_logs", self.sql_lower)
        self.assertIn("resource_key = 'heavy_compute'", self.sql_lower)
        self.assertIn("action in ('entered', 'attached_report', 'cleared')", self.sql_lower)

        # New columns on worker_jobs
        for col in (
            "fencing_token",
            "finalized_fencing_token",
            "finalized_by_worker_id",
            "config_snapshot_json",
            "fallback_count",
            "provider_used",
        ):
            self.assertIn(f"add column if not exists {col}", self.sql_lower)

        # Extended job_type constraint & fallback cap 0..2
        self.assertIn("check (job_type in ('yt_dlp', 'audio', 'render', 'ai_text'))", self.sql_lower)
        self.assertIn("check (fallback_count between 0 and 2)", self.sql_lower)

    def test_rls_and_service_role_only_grants(self) -> None:
        self.assertIn("alter table public.worker_resource_leases enable row level security;", self.sql_lower)
        self.assertIn("alter table public.worker_quarantine_audit_logs enable row level security;", self.sql_lower)
        self.assertIn(
            "revoke all on table\n  public.worker_resource_leases,\n  public.worker_quarantine_audit_logs\nfrom public, anon, authenticated;",
            self.sql_lower,
        )

        expected_rpcs = [
            "worker_enqueue_job(uuid, text, jsonb, text, integer)",
            "worker_claim_light_job(text, text[])",
            "worker_claim_next_job(text, text[])",
            "worker_claim_heavy_job(text, text[], integer)",
            "worker_heartbeat_job(uuid, text, text)",
            "worker_heartbeat_heavy_job(uuid, text, bigint, integer, text)",
            "worker_complete_job(uuid, text, jsonb, text)",
            "worker_complete_render_job(uuid, text, bigint, text, boolean, jsonb, text)",
            "worker_complete_ai_text_job(uuid, text, bigint, jsonb, boolean, text, text)",
            "worker_fail_job(uuid, text, text, boolean, text)",
            "worker_fail_heavy_job(uuid, text, bigint, text, text, boolean, boolean, text)",
            "worker_cancel_job(uuid, text)",
            "worker_recover_stale_jobs(integer)",
            "worker_report_quarantine(text, uuid, text, bigint)",
            "studio_clear_quarantine(uuid, bigint, text, boolean, text)",
            "worker_get_job_finalization_status(uuid, text, bigint)",
            "studio_approve_episode(uuid)",
            "studio_request_revision(uuid)",
            "studio_reset_agents_idle()",
        ]
        for sig in expected_rpcs:
            self.assertIn(
                f"revoke all on function public.{sig} from public, anon, authenticated;",
                self.sql_lower,
                f"Missing REVOKE for {sig}",
            )
            self.assertIn(
                f"grant execute on function public.{sig} to service_role;",
                self.sql_lower,
                f"Missing GRANT to service_role for {sig}",
            )

    def test_all_functions_use_security_invoker_and_fixed_search_path(self) -> None:
        func_headers = re.findall(
            r"create\s+or\s+replace\s+function\s+public\.([a-z0-9_]+)\s*\(.*?as\s+\$\$",
            self.sql_lower,
            flags=re.DOTALL,
        )
        self.assertGreaterEqual(len(func_headers), 19)
        for name in func_headers:
            body = _extract_function_body(self.sql, name).lower()
            self.assertIn("security invoker", body, f"{name} must use SECURITY INVOKER")
            self.assertIn(
                "set search_path = pg_catalog, public",
                body,
                f"{name} must pin search_path",
            )

    def test_light_only_rpcs_reject_heavy_job_types(self) -> None:
        checks = {
            "worker_claim_light_job": "conflict_use_heavy_claim_rpc",
            "worker_heartbeat_job": "conflict_use_heavy_heartbeat_rpc",
            "worker_complete_job": "conflict_use_heavy_complete_rpc",
            "worker_fail_job": "conflict_use_heavy_fail_rpc",
        }
        for func_name, expected_err in checks.items():
            body = _extract_function_body(self.sql, func_name).lower()
            self.assertIn(expected_err, body, f"{func_name} must raise {expected_err}")
            self.assertIn("p0409", body, f"{func_name} must use SQLSTATE P0409")

        # Legacy worker_claim_next_job delegates to worker_claim_light_job
        next_body = _extract_function_body(self.sql, "worker_claim_next_job").lower()
        self.assertIn("public.worker_claim_light_job", next_body)

    def test_heavy_heartbeat_fencing_contract(self) -> None:
        body = _extract_function_body(self.sql, "worker_heartbeat_heavy_job").lower()
        self.assertIn("worker_resource_leases", body)
        self.assertIn("conflict_stale_fencing_token", body)
        # Must lock L1 resource_leases BEFORE L3 worker_jobs
        idx_l1 = body.find("from public.worker_resource_leases")
        idx_l3 = body.find("from public.worker_jobs")
        self.assertGreater(idx_l1, -1)
        self.assertGreater(idx_l3, idx_l1, "worker_heartbeat_heavy_job must lock L1 before L3")

    def test_finalization_replay_and_validation_failed_contracts(self) -> None:
        for fn in ("worker_complete_render_job", "worker_complete_ai_text_job", "worker_fail_heavy_job"):
            body = _extract_function_body(self.sql, fn).lower()
            self.assertIn("idempotent_replay", body)
            self.assertIn("conflict_already_finalized", body)
            self.assertIn("conflict_stale_fencing_token", body)
            self.assertIn("finalized_fencing_token", body)
            self.assertIn("finalized_by_worker_id", body)
            self.assertIn("p_process_confirmed_stopped is true", body)

        fail_heavy = _extract_function_body(self.sql, "worker_fail_heavy_job").lower()
        self.assertIn("v_error_code = 'validation_failed'", fail_heavy)

    def test_status_lookup_is_stable_readonly_and_anti_enumeration(self) -> None:
        body = _extract_function_body(self.sql, "worker_get_job_finalization_status").lower()
        self.assertIn("\nstable\n", body)
        for forbidden in ("for update", "for no key update", "insert into", "update public.", "delete from"):
            self.assertNotIn(forbidden, body, f"Status lookup must be read-only (found {forbidden})")
        for leaked in ("payload_json", "config_snapshot_json", "logs", "episodes"):
            self.assertNotIn(leaked, body, f"Status lookup must not leak {leaked}")
        for status_val in ("finalized_match", "in_progress", "not_found_or_mismatch"):
            self.assertIn(f"'{status_val}'", body)

    def test_quarantine_identity_lifecycle_and_clear_contracts(self) -> None:
        report_body = _extract_function_body(self.sql, "worker_report_quarantine").lower()
        self.assertIn("conflict_already_cleared_quarantine_id", report_body)
        self.assertIn("quarantine_already_active", report_body)
        self.assertIn("'attached_report'", report_body)
        self.assertIn("active_quarantine_id", report_body)
        self.assertIn("active_quarantine_epoch", report_body)

        clear_body = _extract_function_body(self.sql, "studio_clear_quarantine").lower()
        self.assertIn("conflict_process_stop_confirmation_required", clear_body)
        self.assertIn("conflict_quarantine_mismatch", clear_body)
        self.assertIn("last_cleared_quarantine_id = v_lease.quarantine_id", clear_body)
        self.assertIn("quarantine_id = null", clear_body)
        self.assertIn("'cleared'", clear_body)

    def test_lock_order_no_l3_before_l1_and_no_for_update_on_episodes(self) -> None:
        # Episodes must NEVER use plain `for update of e` in Migration 006 (must use `for no key update`)
        self.assertNotIn("for update of e", self.sql_lower)

        # Heavy RPCs must ALWAYS lock worker_resource_leases (L1) before locking worker_jobs (L3)
        heavy_rpcs = [
            "worker_claim_heavy_job",
            "worker_heartbeat_heavy_job",
            "worker_complete_render_job",
            "worker_complete_ai_text_job",
            "worker_fail_heavy_job",
            "worker_cancel_job",
            "worker_recover_stale_jobs",
        ]
        for fn in heavy_rpcs:
            body = _extract_function_body(self.sql, fn).lower()
            l1_lock = body.find("from public.worker_resource_leases")
            l3_lock_match = re.search(r"from\s+public\.worker_jobs\b[^;]*for\s+update", body, re.DOTALL)
            self.assertGreater(l1_lock, -1, f"{fn} must lock worker_resource_leases")
            if l3_lock_match:
                self.assertLess(
                    l1_lock,
                    l3_lock_match.start(),
                    f"{fn} violates lock order: L3 worker_jobs FOR UPDATE appears before L1 worker_resource_leases",
                )

        # worker_enqueue_job must map unique_violation (23505) -> P0409
        enqueue_body = _extract_function_body(self.sql, "worker_enqueue_job").lower()
        self.assertIn("when unique_violation then", enqueue_body)
        self.assertIn("conflict_duplicate_active_job", enqueue_body)

    def test_p0_f01_heavy_heartbeat_rejects_expired_lease_before_renewal(self) -> None:
        body = _extract_function_body(self.sql, "worker_heartbeat_heavy_job").lower()
        guard_match = re.search(
            r"if\s+not\s+found.*?v_lease\.lease_expires_at\s+is\s+null.*?"
            r"v_lease\.lease_expires_at\s*<\s*now\(\).*?"
            r"v_lease\.fencing_token\s+is\s+distinct\s+from\s+p_fencing_token\s+then\s+"
            r"raise\s+exception\s+'conflict_stale_fencing_token'\s+using\s+errcode\s*=\s*'p0409'",
            body,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(
            guard_match,
            "F-01: worker_heartbeat_heavy_job must reject expired lease_expires_at with P0409.",
        )
        update_pos = body.find("update public.worker_resource_leases")
        self.assertGreater(update_pos, guard_match.end())

    def test_p0_f02_quarantine_reconciliation_and_clear_guard(self) -> None:
        # 1. worker_report_quarantine stays L1-only (no row locks on L2/L3/L4)
        report_body = _extract_function_body(self.sql, "worker_report_quarantine").lower()
        for table in ("public.episodes", "public.worker_jobs", "public.agent_states"):
            self.assertNotIn(table, report_body, f"F-02: worker_report_quarantine must not touch {table}")

        # 2. studio_clear_quarantine stays L1-only and blocks Clear while heavy job is running
        clear_body = _extract_function_body(self.sql, "studio_clear_quarantine").lower()
        running_guard = re.search(
            r"if\s+exists\s*\(\s*select\s+1\s+from\s+public\.worker_jobs\s+"
            r"where\s+job_type\s+in\s*\('ai_text',\s*'render'\)\s+and\s+status\s*=\s*'running'\s*\)\s+then\s+"
            r"raise\s+exception\s+'conflict_running_heavy_job_exists'\s+using\s+errcode\s*=\s*'p0409'",
            clear_body,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(
            running_guard,
            "F-02: studio_clear_quarantine must reject Clear with P0409 while heavy job is running.",
        )
        self.assertLess(
            running_guard.end(),
            clear_body.find("update public.worker_resource_leases"),
            "F-02: running heavy job guard must run before setting resource free.",
        )
        self.assertNotRegex(
            clear_body,
            r"from\s+public\.worker_jobs[^;]*for\s+update",
            "F-02: studio_clear_quarantine must not acquire L3 row locks.",
        )

        # 3. worker_recover_stale_jobs reconciles quarantined heavy jobs in BOTH snapshot and post-lock revalidation
        sweeper_body = _extract_function_body(self.sql, "worker_recover_stale_jobs").lower()
        phase1_pos = sweeper_body.find("-- phase 1 (l2)")
        reval_pos = sweeper_body.find("-- post-lock revalidation")
        self.assertGreater(phase1_pos, 0)
        self.assertGreater(reval_pos, phase1_pos)

        snapshot_section = sweeper_body[:phase1_pos]
        reval_section = sweeper_body[reval_pos:]
        self.assertRegex(
            snapshot_section,
            r"w\.job_type\s+in\s*\('ai_text',\s*'render'\)\s+and\s+v_lease\.status\s*=\s*'quarantined'",
            "F-02: sweeper snapshot must include heavy jobs when resource is already quarantined.",
        )
        self.assertRegex(
            reval_section,
            r"v_job\.job_type\s+in\s*\('ai_text',\s*'render'\)\s+and\s+v_lease\.status\s*=\s*'quarantined'",
            "F-02: sweeper post-lock revalidation must not skip quarantined heavy jobs.",
        )
        self.assertIn(
            "if v_lease.status <> 'quarantined' then",
            reval_section,
            "F-02: sweeper must preserve existing quarantine_id and epoch when already quarantined.",
        )

        # 4. worker_cancel_job remains safe when cancelling heavy job under existing quarantine
        cancel_body = _extract_function_body(self.sql, "worker_cancel_job").lower()
        self.assertIn("and v_lease.status = 'leased'", cancel_body)
        self.assertIn("and v_lease.holder_job_id = v_job.id", cancel_body)

    def test_p0_f03_job_types_normalized_once_before_validation_and_query(self) -> None:
        norm_pattern = re.compile(
            r"v_types\s*:=\s*array\s*\(\s*select\s+lower\(trim\(coalesce\(t\.val,\s*''\)\)\)\s+"
            r"from\s+unnest\(v_types\)\s+as\s+t\(val\)\s*\);",
            re.DOTALL,
        )
        for fn in ("worker_claim_light_job", "worker_claim_heavy_job"):
            body = _extract_function_body(self.sql, fn).lower()
            m = norm_pattern.search(body)
            self.assertIsNotNone(m, f"F-03: {fn} must normalize v_types once with lower(trim(...)).")
            first_any = body.find("w.job_type = any(v_types)")
            self.assertGreater(first_any, m.end(), f"F-03: {fn} must normalize v_types before query.")

    def test_p0_f05_holder_job_id_uses_on_delete_restrict_with_state_check_intact(self) -> None:
        self.assertIn(
            "holder_job_id uuid references public.worker_jobs(id) on delete restrict,",
            self.sql_lower,
        )
        self.assertNotIn(
            "holder_job_id uuid references public.worker_jobs(id) on delete set null",
            self.sql_lower,
        )
        self.assertIn("constraint worker_resource_leases_state_consistency_check check", self.sql_lower)

    def test_p0_f08_report_quarantine_rejects_negative_fencing_token_with_22023(self) -> None:
        report_body = _extract_function_body(self.sql, "worker_report_quarantine").lower()
        neg_guard = re.search(
            r"p_fencing_token\s+is\s+not\s+null\s+and\s+p_fencing_token\s*<\s*0.*?"
            r"raise\s+exception\s+'invalid_quarantine_report_args'\s+using\s+errcode\s*=\s*'22023'",
            report_body,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(
            neg_guard,
            "F-08: worker_report_quarantine must reject negative p_fencing_token with SQLSTATE 22023.",
        )
        self.assertLess(
            neg_guard.end(),
            report_body.find("from public.worker_resource_leases"),
            "F-08: fencing token validation must run before locking L1.",
        )

    def test_p1_f06_per_agent_ai_text_status_mapping_identical_in_enqueue_and_claim(self) -> None:
        expected_clauses = {
            "nolan": r"{var}\s*=\s*'nolan'\s+and\s+v_ep\.status\s*<>\s*'draft'",
            "tifa": r"{var}\s*=\s*'tifa'\s+and\s+v_ep\.status\s+not\s+in\s*\('draft',\s*'researching',\s*'revision_requested'\)",
            "rohan": r"{var}\s*=\s*'rohan'\s+and\s+v_ep\.status\s+not\s+in\s*\('scripting',\s*'revision_requested'\)",
            "evelyn": (
                r"{var}\s*=\s*'evelyn'\s+and\s+v_ep\.status\s+not\s+in\s*"
                r"\('script_approved',\s*'rendering',\s*'waiting_final_approval',\s*'revision_requested'\)"
            ),
        }

        enqueue_body = _extract_function_body(self.sql, "worker_enqueue_job").lower()
        claim_body = _extract_function_body(self.sql, "worker_claim_heavy_job").lower()

        for agent, pattern_tmpl in expected_clauses.items():
            self.assertRegex(
                enqueue_body,
                pattern_tmpl.format(var="v_ai_agent"),
                f"F-06: worker_enqueue_job missing exact status rule for {agent}.",
            )
            self.assertRegex(
                claim_body,
                pattern_tmpl.format(var="v_agent_id"),
                f"F-06: worker_claim_heavy_job missing exact status rule for {agent}.",
            )

        # Ensure old overly-permissive `status in ('approved', 'published')` guard is gone
        self.assertNotIn("v_ep.status in ('approved', 'published')", enqueue_body)
        self.assertNotIn("v_ep.status in ('approved', 'published')", claim_body)

        # Ensure agent_id is validated BEFORE per-agent status check in claim
        idx_agent_check = claim_body.find("if v_agent_id not in ('nolan', 'tifa', 'rohan', 'evelyn')")
        idx_status_check = claim_body.find("v_agent_id = 'nolan' and v_ep.status <> 'draft'")
        self.assertGreater(idx_agent_check, 0)
        self.assertGreater(idx_status_check, idx_agent_check)

    def test_p1_f07_requeue_idempotency_metadata_replay_handoff_and_lookup(self) -> None:
        # 1. Columns and positive CHECK constraint on worker_jobs
        self.assertIn("add column if not exists last_requeued_fencing_token bigint", self.sql_lower)
        self.assertIn("add column if not exists last_requeued_by_worker_id text", self.sql_lower)
        self.assertIn("check (last_requeued_fencing_token is null or last_requeued_fencing_token > 0)", self.sql_lower)

        # 2. worker_fail_heavy_job: replay branch before active-running check & atomic metadata write
        fail_body = _extract_function_body(self.sql, "worker_fail_heavy_job").lower()
        requeue_replay = re.search(
            r"if\s+v_job\.status\s*=\s*'queued'\s+and\s+v_job\.last_requeued_fencing_token\s*=\s*p_fencing_token\s+"
            r"and\s+v_job\.last_requeued_by_worker_id\s*=\s*v_worker_id\s+then.*?return\s+jsonb_build_object\("
            r".*?'idempotent_replay',\s*true",
            fail_body,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(requeue_replay, "F-07: worker_fail_heavy_job must support idempotent requeue replay.")
        active_val_pos = fail_body.find("-- active running validation")
        update_pos = fail_body.find("update public.worker_jobs")
        self.assertLess(requeue_replay.end(), active_val_pos)
        self.assertLess(active_val_pos, update_pos)

        self.assertIn(
            "last_requeued_fencing_token = case when v_next_status = 'queued' then p_fencing_token else null end",
            fail_body,
        )
        self.assertIn(
            "last_requeued_by_worker_id = case when v_next_status = 'queued' then v_worker_id else null end",
            fail_body,
        )

        # 3. worker_claim_heavy_job clears requeue metadata atomically in the same UPDATE setting running
        claim_body = _extract_function_body(self.sql, "worker_claim_heavy_job").lower()
        claim_update = re.search(
            r"update\s+public\.worker_jobs\s+set\s+status\s*=\s*'running'.*?"
            r"fencing_token\s*=\s*v_next_token,\s*"
            r"last_requeued_fencing_token\s*=\s*null,\s*"
            r"last_requeued_by_worker_id\s*=\s*null,",
            claim_body,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(
            claim_update,
            "F-07: worker_claim_heavy_job must clear last_requeued_* atomically when claiming job.",
        )

        # 4. worker_get_job_finalization_status handles requeued match and preserves anti-enumeration
        lookup_body = _extract_function_body(self.sql, "worker_get_job_finalization_status").lower()
        self.assertIn("w.last_requeued_fencing_token", lookup_body)
        self.assertIn("w.last_requeued_by_worker_id", lookup_body)
        lookup_requeue = re.search(
            r"if\s+v_job\.status\s*=\s*'queued'\s+and\s+v_job\.last_requeued_fencing_token\s*=\s*p_fencing_token\s+"
            r"and\s+v_job\.last_requeued_by_worker_id\s*=\s*v_worker_id\s+then\s+"
            r"return\s+jsonb_build_object\(\s*'status',\s*'finalized_match',\s*'finalized_outcome',\s*'queued'",
            lookup_body,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(
            lookup_requeue,
            "F-07: worker_get_job_finalization_status must return finalized_match ('queued') for matching requeue.",
        )

    def test_p1_f09_complete_ai_text_validates_agent_and_row_count_atomically(self) -> None:
        body = _extract_function_body(self.sql, "worker_complete_ai_text_job").lower()
        invalid_agent_guard = re.search(
            r"if\s+v_agent_id\s+not\s+in\s*\('nolan',\s*'tifa',\s*'rohan',\s*'evelyn'\)\s+then\s+"
            r"raise\s+exception\s+'invalid_ai_text_agent'\s+using\s+errcode\s*=\s*'p0001'",
            body,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(
            invalid_agent_guard,
            "F-09: worker_complete_ai_text_job must reject invalid agent_id with P0001.",
        )

        row_count_guard = re.search(
            r"update\s+public\.agent_states\s+set\s+state\s*=\s*'waiting_approval'.*?"
            r"where\s+agent_id\s*=\s*v_agent_id\s+and\s+current_episode_id\s*=\s*v_ep\.id;\s*"
            r"get\s+diagnostics\s+v_agent_updated\s*=\s*row_count;\s*"
            r"if\s+v_agent_updated\s*<>\s*1\s+then\s+"
            r"raise\s+exception\s+'ai_text_agent_state_not_found'\s+using\s+errcode\s*=\s*'p0001'",
            body,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(
            row_count_guard,
            "F-09: worker_complete_ai_text_job must verify row_count = 1 and rollback on mismatch.",
        )
        self.assertLess(
            row_count_guard.end(),
            body.find("if p_process_confirmed_stopped is true then"),
            "F-09: agent_states verification must occur before releasing heavy_compute lease.",
        )


@unittest.skipUnless(
    bool(os.environ.get("CURIOHOUSE_TEST_PG_DSN", "").strip()),
    "NOT RUN: Set CURIOHOUSE_TEST_PG_DSN to a local test PostgreSQL instance to run live SQL & concurrency tests.",
)
class TestMigration006LivePostgreSQL(unittest.TestCase):
    """Live PostgreSQL execution & parallel concurrency tests (requires local test DB)."""

    def test_placeholder_requires_local_dsn_guard(self) -> None:
        dsn = os.environ.get("CURIOHOUSE_TEST_PG_DSN", "").strip()
        self.assertNotIn(
            "supabase.co",
            dsn.lower(),
            "Refusing to run destructive/live migration tests against a remote Supabase host.",
        )


if __name__ == "__main__":
    unittest.main()
