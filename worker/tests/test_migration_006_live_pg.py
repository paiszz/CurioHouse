"""Milestone 3.5A — P2 Live PostgreSQL & Parallel Concurrency Validation Harness.

Executes Migrations 001 -> 006 against a clean, disposable local PostgreSQL 15/16
instance (never production) and validates:
  1. Fresh migration execution, `pg_proc` catalog, RLS, and `service_role`-only grants.
  2. All P0 live runtime tests (F-01, F-02, F-03, F-05, F-08).
  3. All P1 live runtime tests (F-06, F-07, F-09 + replay matrix & status lookup).
  4. All 8 multi-connection parallel concurrency scenarios (deadlock `40P01` & race checks).

Requires:
  - `CURIOHOUSE_TEST_PG_DSN` pointing to a local disposable PostgreSQL database
    (refuses any remote `supabase.co` host).
  - `psycopg` (v3) installed in the P2 virtual environment.
"""

from __future__ import annotations

import json
import os
import threading
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

try:
    import psycopg
    from psycopg import errors as pg_errors
    from psycopg.rows import dict_row
except ImportError:  # pragma: no cover - handled by skip guard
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
]

ALL_EPISODE_STATUSES = [
    "draft",
    "researching",
    "scripting",
    "storyboarding",
    "waiting_script_approval",
    "script_approved",
    "producing_audio",
    "rendering",
    "waiting_final_approval",
    "revision_requested",
    "approved",
    "published",
    "error",
]

AI_TEXT_ALLOWED_STATUSES = {
    "nolan": {"draft"},
    "tifa": {"draft", "researching", "revision_requested"},
    "rohan": {"scripting", "revision_requested"},
    "evelyn": {
        "script_approved",
        "rendering",
        "waiting_final_approval",
        "revision_requested",
    },
}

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


def _get_safe_dsn() -> str:
    dsn = os.environ.get("CURIOHOUSE_TEST_PG_DSN", "").strip()
    if not dsn:
        return ""
    lowered = dsn.lower()
    if "supabase.co" in lowered or "supabase.com" in lowered:
        raise RuntimeError(
            "SAFETY BLOCK: Refusing to run P2 tests against a remote Supabase host."
        )
    if "127.0.0.1" not in lowered and "localhost" not in lowered:
        raise RuntimeError(
            "SAFETY BLOCK: CURIOHOUSE_TEST_PG_DSN must target localhost / 127.0.0.1 only."
        )
    return dsn


def _connect(dsn: str, *, autocommit: bool = False) -> Any:
    conn = psycopg.connect(dsn, autocommit=autocommit, row_factory=dict_row)
    with conn.cursor() as cur:
        cur.execute("set role service_role;")
    if not autocommit:
        conn.commit()
    return conn


def _reset_test_data(conn: Any) -> dict[str, str]:
    """Resets mutable test rows while preserving schema & migrations."""
    with conn.cursor() as cur:
        cur.execute("reset role;")
        cur.execute("delete from public.worker_quarantine_audit_logs;")
        cur.execute("set role service_role;")
        cur.execute(
            """
            update public.worker_resource_leases
            set
              status = 'free',
              fencing_token = 0,
              holder_worker_id = null,
              holder_job_id = null,
              lease_expires_at = null,
              quarantine_id = null,
              quarantine_epoch = 0,
              quarantine_reason = null,
              quarantined_at = null,
              last_cleared_quarantine_id = null,
              last_cleared_epoch = 0,
              last_cleared_at = null
            where resource_key = 'heavy_compute';
            """
        )
        cur.execute("delete from public.worker_jobs;")
        cur.execute("delete from public.agent_states;")
        cur.execute("delete from public.ideas_ledger;")
        cur.execute("delete from public.episodes;")
        cur.execute("delete from public.channels;")

        cur.execute(
            """
            insert into public.channels (slug, name, style_type, tone_prompt, voice_id)
            values
              ('distriklol', 'Distriklol', 'hybrid_25d', 'Komedi absurd', 'id-ID-ArdiNeural'),
              ('lunavault', 'LunaVault', 'documentary_collage', 'Misteri arsip gelap', 'id-ID-GadisNeural')
            returning id, slug;
            """
        )
        channels = {row["slug"]: str(row["id"]) for row in cur.fetchall()}

        cur.execute(
            """
            insert into public.agent_states (agent_id, name, state, bubble_text)
            values
              ('boss', 'Bos (CEO)', 'idle', 'Siap memberi misi.'),
              ('nolan', 'Nolan', 'idle', 'Standby.'),
              ('tifa', 'Tifa', 'idle', 'Standby.'),
              ('rohan', 'Rohan', 'idle', 'Standby.'),
              ('marika', 'Marika', 'idle', 'Standby.'),
              ('ekko', 'Ekko', 'idle', 'Standby.'),
              ('evelyn', 'Evelyn', 'idle', 'Standby.');
            """
        )
    conn.commit()
    return channels


def _insert_episode(
    conn: Any,
    channel_id: str,
    episode_number: int,
    status: str = "draft",
    selected_script: str | None = "Naskah uji",
    audio_url: str | None = None,
) -> str:
    with conn.cursor() as cur:
        cur.execute(
            """
            insert into public.episodes (
              channel_id, episode_number, status, selected_script, audio_url
            )
            values (%s, %s, %s, %s, %s)
            returning id;
            """,
            (channel_id, episode_number, status, selected_script, audio_url),
        )
        ep_id = str(cur.fetchone()["id"])
    conn.commit()
    return ep_id


@unittest.skipUnless(
    psycopg is not None and bool(_get_safe_dsn()),
    "NOT RUN: Requires psycopg v3 and local CURIOHOUSE_TEST_PG_DSN.",
)
class TestMigration006LivePostgreSQL(unittest.TestCase):
    """Full P2 live PostgreSQL migration, P0/P1 runtime, and concurrency validation."""

    dsn: str = ""
    pg_version: str = ""

    @classmethod
    def setUpClass(cls) -> None:
        cls.dsn = _get_safe_dsn()
        with psycopg.connect(cls.dsn, autocommit=True, row_factory=dict_row) as admin:
            with admin.cursor() as cur:
                cur.execute("select version() as v;")
                cls.pg_version = cur.fetchone()["v"]
                cur.execute("drop schema if exists public cascade; create schema public;")
                cur.execute("drop schema if exists storage cascade;")
                cur.execute(SUPABASE_COMPAT_BOOTSTRAP_SQL)

            for fname in MIGRATION_FILES:
                sql = (MIGRATIONS_DIR / fname).read_text(encoding="utf-8")
                with admin.transaction():
                    with admin.cursor() as cur:
                        cur.execute(sql)

    def setUp(self) -> None:
        self.conn = _connect(self.dsn)
        self.channels = _reset_test_data(self.conn)

    def tearDown(self) -> None:
        if hasattr(self, "conn") and self.conn and not self.conn.closed:
            self.conn.close()

    # ------------------------------------------------------------------
    # Section 3: Fresh Migration, pg_proc, RLS, & Grants Validation
    # ------------------------------------------------------------------

    def test_01_fresh_migration_catalog_security_and_zero_old_overload(self) -> None:
        with self.conn.cursor() as cur:
            # 1. Zero 5-arg overload of worker_complete_render_job
            cur.execute(
                """
                select p.proname, pg_get_function_identity_arguments(p.oid) as args
                from pg_proc p
                join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public'
                  and p.proname = 'worker_complete_render_job';
                """
            )
            render_fns = cur.fetchall()
            self.assertEqual(len(render_fns), 1, f"Expected exactly 1 signature, got {render_fns}")
            self.assertEqual(
                render_fns[0]["args"],
                "p_job_id uuid, p_worker_id text, p_fencing_token bigint, p_video_url text, "
                "p_process_confirmed_stopped boolean, p_result_json jsonb, p_log_line text",
            )

            # 2. All 19 expected RPCs: SECURITY INVOKER, pinned search_path, service_role ONLY
            expected_names = {
                "worker_enqueue_job",
                "worker_claim_light_job",
                "worker_claim_next_job",
                "worker_claim_heavy_job",
                "worker_heartbeat_job",
                "worker_heartbeat_heavy_job",
                "worker_complete_job",
                "worker_complete_render_job",
                "worker_complete_ai_text_job",
                "worker_fail_job",
                "worker_fail_heavy_job",
                "worker_cancel_job",
                "worker_recover_stale_jobs",
                "worker_report_quarantine",
                "studio_clear_quarantine",
                "worker_get_job_finalization_status",
                "studio_approve_episode",
                "studio_request_revision",
                "studio_reset_agents_idle",
            }
            cur.execute(
                """
                select
                  p.proname,
                  p.prosecdef,
                  p.provolatile,
                  p.proconfig,
                  has_function_privilege('service_role', p.oid, 'EXECUTE') as sr_exec,
                  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
                  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
                  has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec
                from pg_proc p
                join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public'
                  and p.proname = any(%s);
                """,
                (list(expected_names),),
            )
            rows = cur.fetchall()
            self.assertEqual({r["proname"] for r in rows}, expected_names)
            for row in rows:
                self.assertFalse(row["prosecdef"], f"{row['proname']} must be SECURITY INVOKER")
                self.assertIn("search_path=pg_catalog, public", row["proconfig"] or [])
                self.assertTrue(row["sr_exec"], f"{row['proname']} must grant EXECUTE to service_role")
                self.assertFalse(row["anon_exec"], f"{row['proname']} must NOT grant to anon")
                self.assertFalse(row["auth_exec"], f"{row['proname']} must NOT grant to authenticated")
                self.assertFalse(row["pub_exec"], f"{row['proname']} must NOT grant to public")
                if row["proname"] == "worker_get_job_finalization_status":
                    self.assertEqual(row["provolatile"], "s", "Status lookup must be STABLE")

            # 3. RLS enabled & anon/authenticated denied on new tables
            cur.execute(
                """
                select
                  c.relname,
                  c.relrowsecurity,
                  has_table_privilege('anon', c.oid, 'SELECT') as anon_sel,
                  has_table_privilege('authenticated', c.oid, 'SELECT') as auth_sel
                from pg_class c
                join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public'
                  and c.relname in ('worker_resource_leases', 'worker_quarantine_audit_logs');
                """
            )
            tbls = cur.fetchall()
            self.assertEqual(len(tbls), 2)
            for t in tbls:
                self.assertTrue(t["relrowsecurity"])
                self.assertFalse(t["anon_sel"])
                self.assertFalse(t["auth_sel"])

    # ------------------------------------------------------------------
    # Section 4: P0 Live Runtime Tests (F-01, F-02, F-03, F-05, F-08)
    # ------------------------------------------------------------------

    def test_02_p0_f01_heavy_heartbeat_fencing_and_expiry(self) -> None:
        ep_id = _insert_episode(self.conn, self.channels["distriklol"], 1, status="draft")
        with self.conn.cursor() as cur:
            cur.execute(
                "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb) as res;",
                (ep_id, json.dumps({"agent_id": "nolan"})),
            )
            cur.execute("select public.worker_claim_heavy_job('worker-a', array['ai_text'], 90) as res;")
            claimed = cur.fetchone()["res"]
            job_id = claimed["id"]
            token = claimed["fencing_token"]
            self.conn.commit()

            # Valid heartbeat succeeds
            cur.execute(
                "select public.worker_heartbeat_heavy_job(%s, 'worker-a', %s, 90, 'alive') as res;",
                (job_id, token),
            )
            hb = cur.fetchone()["res"]
            self.assertEqual(hb["fencing_token"], token)
            self.conn.commit()

            # Wrong worker rejected P0409
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_heartbeat_heavy_job(%s, 'worker-b', %s, 90);",
                    (job_id, token),
                )
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.conn.rollback()

            # Wrong fencing token rejected P0409
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_heartbeat_heavy_job(%s, 'worker-a', %s, 90);",
                    (job_id, token + 99),
                )
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.conn.rollback()

            # lease_expires_at NULL while leased rejected by table CHECK (23514)
            with self.assertRaises(pg_errors.CheckViolation) as cm:
                cur.execute(
                    "update public.worker_resource_leases set lease_expires_at = null where resource_key = 'heavy_compute';"
                )
            self.assertEqual(cm.exception.sqlstate, "23514")
            self.conn.rollback()

            # Expired lease (> 90s) rejected by heartbeat with P0409 without renewing
            cur.execute(
                """
                update public.worker_resource_leases
                set lease_expires_at = now() - interval '15 seconds'
                where resource_key = 'heavy_compute'
                returning lease_expires_at;
                """
            )
            expired_ts = cur.fetchone()["lease_expires_at"]
            self.conn.commit()

            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_heartbeat_heavy_job(%s, 'worker-a', %s, 90);",
                    (job_id, token),
                )
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.conn.rollback()

            cur.execute(
                "select lease_expires_at from public.worker_resource_leases where resource_key = 'heavy_compute';"
            )
            self.assertEqual(cur.fetchone()["lease_expires_at"], expired_ts)

    def test_03_p0_f02_quarantine_reconciliation_pre90s_and_cancel_path(self) -> None:
        ep_id = _insert_episode(
            self.conn,
            self.channels["distriklol"],
            2,
            status="producing_audio",
            audio_url="storage://curiohouse-media/distriklol/ep2/audio/final_audio.mp3",
        )
        u1 = str(uuid.uuid4())
        u2 = str(uuid.uuid4())
        with self.conn.cursor() as cur:
            cur.execute("select public.worker_enqueue_job(%s, 'render', '{}'::jsonb);", (ep_id,))
            cur.execute("select public.worker_claim_heavy_job('worker-a', array['render'], 90) as res;")
            claimed = cur.fetchone()["res"]
            job_id = claimed["id"]
            self.conn.commit()

            # 1. Worker B reports quarantine U1
            cur.execute(
                "select public.worker_report_quarantine('worker-b', %s, 'WAIT_ABANDONED', %s) as res;",
                (u1, claimed["fencing_token"]),
            )
            rep1 = cur.fetchone()["res"]
            self.assertTrue(rep1["accepted"])
            self.assertEqual(rep1["active_quarantine_id"], u1)
            self.assertEqual(rep1["active_quarantine_epoch"], 1)
            self.conn.commit()

            # 2. Duplicate U1 is idempotent (epoch stays 1)
            cur.execute(
                "select public.worker_report_quarantine('worker-b', %s, 'WAIT_ABANDONED') as res;",
                (u1,),
            )
            rep_dup = cur.fetchone()["res"]
            self.assertTrue(rep_dup["accepted"])
            self.assertEqual(rep_dup["active_quarantine_epoch"], 1)
            self.conn.commit()

            # 3. Different ID U2 while U1 active does NOT replace U1 or bump epoch
            cur.execute(
                "select public.worker_report_quarantine('worker-c', %s, 'SECOND_INCIDENT') as res;",
                (u2,),
            )
            rep_u2 = cur.fetchone()["res"]
            self.assertFalse(rep_u2["accepted"])
            self.assertEqual(rep_u2["code"], "QUARANTINE_ALREADY_ACTIVE")
            self.assertEqual(rep_u2["active_quarantine_id"], u1)
            self.assertEqual(rep_u2["active_quarantine_epoch"], 1)
            self.conn.commit()

            # 4. CEO Clear rejected while W1 still running
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.studio_clear_quarantine(%s, 1, 'Verified dead', true, 'ceo-sess-1');",
                    (u1,),
                )
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_RUNNING_HEAVY_JOB_EXISTS", str(cm.exception))
            self.conn.rollback()

            # 5. Sweeper runs IMMEDIATELY (< 90s since heartbeat!) -> reconciles W1 without changing U1/epoch
            cur.execute("select public.worker_recover_stale_jobs(90) as res;")
            rec = cur.fetchone()["res"]
            self.assertEqual(rec["failed_count"], 1)
            self.assertEqual(rec["quarantine_id"], u1)
            self.assertEqual(rec["quarantine_epoch"], 1)
            self.assertFalse(rec["quarantined_triggered"])
            self.conn.commit()

            cur.execute("select status from public.worker_jobs where id = %s;", (job_id,))
            self.assertEqual(cur.fetchone()["status"], "failed")
            cur.execute("select state from public.agent_states where agent_id = 'ekko';")
            self.assertEqual(cur.fetchone()["state"], "error")
            cur.execute("select status, quarantine_id, quarantine_epoch from public.worker_resource_leases where resource_key = 'heavy_compute';")
            lease_row = cur.fetchone()
            self.assertEqual(lease_row["status"], "quarantined")
            self.assertEqual(str(lease_row["quarantine_id"]), u1)
            self.assertEqual(lease_row["quarantine_epoch"], 1)

            # 6. CEO Clear now succeeds
            cur.execute(
                "select public.studio_clear_quarantine(%s, 1, 'Processes confirmed dead', true, 'ceo-sess-1') as res;",
                (u1,),
            )
            cleared = cur.fetchone()["res"]
            self.assertEqual(cleared["resource_status"], "free")
            self.assertEqual(cleared["cleared_quarantine_id"], u1)
            self.conn.commit()

            # 7. Next sweeper does NOT re-quarantine
            cur.execute("select public.worker_recover_stale_jobs(90) as res;")
            rec2 = cur.fetchone()["res"]
            self.assertFalse(rec2["quarantined_triggered"])
            self.conn.commit()

            # 8. Replay of already-cleared U1 rejected P0409
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_report_quarantine('worker-b', %s, 'OLD_REPLAY');",
                    (u1,),
                )
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.conn.rollback()

            # 9. Cancel running heavy job moves resource to quarantined (not free)
            cur.execute("select public.worker_enqueue_job(%s, 'render', '{}'::jsonb);", (ep_id,))
            cur.execute("select public.worker_claim_heavy_job('worker-a', array['render'], 90) as res;")
            job2_id = cur.fetchone()["res"]["id"]
            cur.execute("select public.worker_cancel_job(%s, 'CEO stop') as res;", (job2_id,))
            canc = cur.fetchone()["res"]
            self.assertEqual(canc["status"], "cancelled")
            self.assertEqual(canc["resource_status"], "quarantined")
            self.conn.commit()

    def test_04_p0_f03_f05_f08_normalization_fk_restrict_and_negative_token(self) -> None:
        ep_light = _insert_episode(self.conn, self.channels["distriklol"], 3, status="script_approved")
        ep_heavy = _insert_episode(self.conn, self.channels["lunavault"], 1, status="draft")

        with self.conn.cursor() as cur:
            # F-08: negative fencing token -> 22023
            with self.assertRaises(pg_errors.InvalidParameterValue) as cm:
                cur.execute(
                    "select public.worker_report_quarantine('worker-a', %s, 'BAD_TOKEN', -5);",
                    (str(uuid.uuid4()),),
                )
            self.assertEqual(cm.exception.sqlstate, "22023")
            self.conn.rollback()

            # F-03: uppercase + whitespace normalization on enqueue & claim
            cur.execute("select public.worker_enqueue_job(%s, ' AUDIO ', '{}'::jsonb);", (ep_light,))
            cur.execute(
                "select public.worker_enqueue_job(%s, ' AI_TEXT ', %s::jsonb);",
                (ep_heavy, json.dumps({"agent_id": "nolan"})),
            )
            self.conn.commit()

            # Invalid job type -> 22023
            with self.assertRaises(pg_errors.InvalidParameterValue) as cm:
                cur.execute("select public.worker_claim_heavy_job('worker-a', array['audio'], 90);")
            self.assertEqual(cm.exception.sqlstate, "22023")
            self.conn.rollback()

            # Legacy light claim rejects render/ai_text with P0409
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute("select public.worker_claim_next_job('worker-a', array[' AI_TEXT ']);")
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.conn.rollback()

            # Heavy claim succeeds with uppercase/whitespace
            cur.execute("select public.worker_claim_heavy_job('worker-a', array[' AI_TEXT '], 90) as res;")
            heavy_job = cur.fetchone()["res"]
            self.assertIsNotNone(heavy_job)
            self.assertEqual(heavy_job["job_type"], "ai_text")
            self.conn.commit()

            # Light claim succeeds EVEN WHILE heavy_compute is leased, with uppercase/whitespace
            cur.execute("select public.worker_claim_light_job('worker-light', array[' AUDIO ']) as res;")
            light_job = cur.fetchone()["res"]
            self.assertIsNotNone(light_job)
            self.assertEqual(light_job["job_type"], "audio")
            self.conn.commit()

            # Legacy light RPCs reject heavy job with P0409
            for call_sql in (
                "select public.worker_heartbeat_job(%s, 'worker-a', null);",
                "select public.worker_complete_job(%s, 'worker-a', '{}'::jsonb, null);",
                "select public.worker_fail_job(%s, 'worker-a', 'err', false, null);",
            ):
                with self.assertRaises(psycopg.Error) as cm:
                    cur.execute(call_sql, (heavy_job["id"],))
                self.assertEqual(cm.exception.sqlstate, "P0409")
                self.conn.rollback()

            # F-05: Deleting active lease holder job rejected with 23503 (ON DELETE RESTRICT)
            with self.assertRaises(pg_errors.ForeignKeyViolation) as cm:
                cur.execute("delete from public.worker_jobs where id = %s;", (heavy_job["id"],))
            self.assertEqual(cm.exception.sqlstate, "23503")
            self.conn.rollback()

            # Release lease via fail_heavy -> delete now succeeds & lease row remains intact
            cur.execute(
                "select public.worker_fail_heavy_job(%s, 'worker-a', %s, 'done', 'validation_failed', false, true);",
                (heavy_job["id"], heavy_job["fencing_token"]),
            )
            cur.execute("delete from public.worker_jobs where id = %s;", (heavy_job["id"],))
            cur.execute("select status from public.worker_resource_leases where resource_key = 'heavy_compute';")
            self.assertEqual(cur.fetchone()["status"], "free")
            self.conn.commit()

    # ------------------------------------------------------------------
    # Section 5: P1 Live Runtime Tests (F-06, F-07, F-09)
    # ------------------------------------------------------------------

    def test_05_p1_f06_per_agent_status_matrix_and_23505_mapping(self) -> None:
        ep_num = 10
        with self.conn.cursor() as cur:
            # Unknown agent rejected 22023
            ep_u = _insert_episode(self.conn, self.channels["distriklol"], ep_num, status="draft")
            with self.assertRaises(pg_errors.InvalidParameterValue) as cm:
                cur.execute(
                    "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                    (ep_u, json.dumps({"agent_id": "marika"})),
                )
            self.assertEqual(cm.exception.sqlstate, "22023")
            self.conn.rollback()
            cur.execute("delete from public.episodes where id = %s;", (ep_u,))
            self.conn.commit()

            for agent, allowed in AI_TEXT_ALLOWED_STATUSES.items():
                for status in ALL_EPISODE_STATUSES:
                    ep_num += 1
                    cur.execute(
                        """
                        update public.worker_resource_leases
                        set status='free', holder_worker_id=null, holder_job_id=null, lease_expires_at=null,
                            quarantine_id=null, quarantine_reason=null, quarantined_at=null
                        where resource_key='heavy_compute';
                        """
                    )
                    cur.execute("delete from public.worker_jobs;")
                    cur.execute("delete from public.episodes;")
                    cur.execute("update public.agent_states set state = 'idle', current_episode_id = null;")
                    self.conn.commit()
                    ep_id = _insert_episode(self.conn, self.channels["distriklol"], ep_num, status=status)

                    if status in allowed:
                        cur.execute(
                            "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb) as res;",
                            (ep_id, json.dumps({"agent_id": agent})),
                        )
                        enq = cur.fetchone()["res"]
                        self.assertEqual(enq["status"], "queued")
                        # Duplicate enqueue -> P0409
                        with self.assertRaises(psycopg.Error) as dup_cm:
                            cur.execute(
                                "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                                (ep_id, json.dumps({"agent_id": agent})),
                            )
                        self.assertEqual(dup_cm.exception.sqlstate, "P0409")
                        self.conn.rollback()

                        # Re-enqueue after rollback & verify claim_heavy succeeds
                        cur.execute(
                            "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                            (ep_id, json.dumps({"agent_id": agent})),
                        )
                        cur.execute("select public.worker_claim_heavy_job('worker-a', array['ai_text'], 90) as res;")
                        cl = cur.fetchone()["res"]
                        self.assertIsNotNone(cl, f"Expected claim to succeed for {agent} in {status}")
                        self.conn.commit()
                    else:
                        with self.assertRaises(psycopg.Error) as cm:
                            cur.execute(
                                "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                                (ep_id, json.dumps({"agent_id": agent})),
                            )
                        self.assertEqual(cm.exception.sqlstate, "P0409")
                        self.conn.rollback()

                        # Even if a queued row exists directly, claim_heavy rejects & marks failed
                        cur.execute(
                            """
                            insert into public.worker_jobs (episode_id, job_type, payload_json, status, attempts, max_attempts)
                            values (%s, 'ai_text', %s::jsonb, 'queued', 0, 3)
                            returning id;
                            """,
                            (ep_id, json.dumps({"agent_id": agent})),
                        )
                        jid = cur.fetchone()["id"]
                        cur.execute("select public.worker_claim_heavy_job('worker-a', array['ai_text'], 90) as res;")
                        self.assertIsNone(cur.fetchone()["res"])
                        cur.execute("select status, last_error from public.worker_jobs where id = %s;", (jid,))
                        jrow = cur.fetchone()
                        self.assertEqual(jrow["status"], "failed")
                        self.assertEqual(jrow["last_error"], "CONFLICT_INVALID_AI_TEXT_STATUS")
                        self.conn.commit()

    def test_06_p1_f07_requeue_handoff_replay_matrix_and_status_lookup(self) -> None:
        ep_id = _insert_episode(self.conn, self.channels["distriklol"], 100, status="draft")
        with self.conn.cursor() as cur:
            cur.execute(
                "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb, 'distriklol', 3);",
                (ep_id, json.dumps({"agent_id": "nolan"})),
            )
            cur.execute("select public.worker_claim_heavy_job('worker-a', array['ai_text'], 90) as res;")
            job_a = cur.fetchone()["res"]
            jid = job_a["id"]
            tok_a = job_a["fencing_token"]
            self.conn.commit()

            # Status lookup while running -> in_progress
            cur.execute("select public.worker_get_job_finalization_status(%s, 'worker-a', %s) as res;", (jid, tok_a))
            st_run = cur.fetchone()["res"]
            self.assertEqual(st_run["status"], "in_progress")
            self.assertEqual(set(st_run.keys()), {"status", "finalized_outcome", "resource_status"})

            # Worker A retryable requeue
            cur.execute(
                "select public.worker_fail_heavy_job(%s, 'worker-a', %s, 'transient', 'transient_net', true, true) as res;",
                (jid, tok_a),
            )
            req1 = cur.fetchone()["res"]
            self.assertEqual(req1["status"], "queued")
            self.assertFalse(req1["idempotent_replay"])
            self.assertEqual(req1["resource_status"], "free")
            self.conn.commit()

            # Verify metadata saved
            cur.execute(
                "select last_requeued_fencing_token, last_requeued_by_worker_id from public.worker_jobs where id = %s;",
                (jid,),
            )
            meta = cur.fetchone()
            self.assertEqual(meta["last_requeued_fencing_token"], tok_a)
            self.assertEqual(meta["last_requeued_by_worker_id"], "worker-a")

            # Worker A replay while queued -> idempotent_replay=True
            cur.execute(
                "select public.worker_fail_heavy_job(%s, 'worker-a', %s, 'transient', 'transient_net', true, true) as res;",
                (jid, tok_a),
            )
            req_rep = cur.fetchone()["res"]
            self.assertTrue(req_rep["idempotent_replay"])
            self.assertEqual(req_rep["status"], "queued")

            # Status lookup Worker A while queued -> finalized_match ('queued')
            cur.execute("select public.worker_get_job_finalization_status(%s, 'worker-a', %s) as res;", (jid, tok_a))
            st_q = cur.fetchone()["res"]
            self.assertEqual(st_q["status"], "finalized_match")
            self.assertEqual(st_q["finalized_outcome"], "queued")

            # Worker B claims job -> clears last_requeued_* atomically & increments token
            cur.execute("select public.worker_claim_heavy_job('worker-b', array['ai_text'], 90) as res;")
            job_b = cur.fetchone()["res"]
            tok_b = job_b["fencing_token"]
            self.assertEqual(tok_b, tok_a + 1)
            self.conn.commit()

            cur.execute(
                "select last_requeued_fencing_token, last_requeued_by_worker_id, locked_by, fencing_token from public.worker_jobs where id = %s;",
                (jid,),
            )
            meta_b = cur.fetchone()
            self.assertIsNone(meta_b["last_requeued_fencing_token"])
            self.assertIsNone(meta_b["last_requeued_by_worker_id"])
            self.assertEqual(meta_b["locked_by"], "worker-b")
            self.assertEqual(meta_b["fencing_token"], tok_b)

            # Worker A replay after Worker B claim -> P0409, Worker B state untouched
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_fail_heavy_job(%s, 'worker-a', %s, 'transient', 'transient_net', true, true);",
                    (jid, tok_a),
                )
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.conn.rollback()

            # Worker A status lookup after handoff -> not_found_or_mismatch
            cur.execute("select public.worker_get_job_finalization_status(%s, 'worker-a', %s) as res;", (jid, tok_a))
            self.assertEqual(cur.fetchone()["res"]["status"], "not_found_or_mismatch")

            # Worker B completes AI text -> test replay matrix
            cur.execute(
                "select public.worker_complete_ai_text_job(%s, 'worker-b', %s, %s::jsonb, true, 'antigravity_cli') as res;",
                (jid, tok_b, json.dumps({"ideas": ["a"]})),
            )
            comp1 = cur.fetchone()["res"]
            self.assertEqual(comp1["status"], "completed")
            self.assertFalse(comp1["idempotent_replay"])
            self.conn.commit()

            # Same outcome + worker + token -> idempotent_replay=True
            cur.execute(
                "select public.worker_complete_ai_text_job(%s, 'worker-b', %s, %s::jsonb, true, 'antigravity_cli') as res;",
                (jid, tok_b, json.dumps({"ideas": ["a"]})),
            )
            self.assertTrue(cur.fetchone()["res"]["idempotent_replay"])

            # Cross-outcome (completed -> failed) -> CONFLICT_ALREADY_FINALIZED (P0409)
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_fail_heavy_job(%s, 'worker-b', %s, 'err', null, false, true);",
                    (jid, tok_b),
                )
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_ALREADY_FINALIZED", str(cm.exception))
            self.conn.rollback()

            # Wrong token -> CONFLICT_STALE_FENCING_TOKEN (P0409)
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_complete_ai_text_job(%s, 'worker-b', %s, %s::jsonb, true);",
                    (jid, tok_b + 1, json.dumps({"ideas": ["a"]})),
                )
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_STALE_FENCING_TOKEN", str(cm.exception))
            self.conn.rollback()

            # Wrong worker -> CONFLICT_STALE_FENCING_TOKEN (P0409)
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_complete_ai_text_job(%s, 'worker-a', %s, %s::jsonb, true);",
                    (jid, tok_b, json.dumps({"ideas": ["a"]})),
                )
            self.assertEqual(cm.exception.sqlstate, "P0409")
            self.conn.rollback()

            # Status lookup Worker B -> finalized_match ('completed'); nonexistent -> not_found_or_mismatch
            cur.execute("select public.worker_get_job_finalization_status(%s, 'worker-b', %s) as res;", (jid, tok_b))
            st_fin = cur.fetchone()["res"]
            self.assertEqual(st_fin["status"], "finalized_match")
            self.assertEqual(st_fin["finalized_outcome"], "completed")

            cur.execute(
                "select public.worker_get_job_finalization_status(%s, 'worker-b', %s) as res;",
                (str(uuid.uuid4()), tok_b),
            )
            self.assertEqual(cur.fetchone()["res"]["status"], "not_found_or_mismatch")

    def test_07_p1_f09_ai_text_completion_agent_state_rollback_atomicity(self) -> None:
        ep_id = _insert_episode(self.conn, self.channels["distriklol"], 101, status="draft")
        with self.conn.cursor() as cur:
            cur.execute(
                "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                (ep_id, json.dumps({"agent_id": "nolan"})),
            )
            cur.execute("select public.worker_claim_heavy_job('worker-a', array['ai_text'], 90) as res;")
            job = cur.fetchone()["res"]
            jid = job["id"]
            tok = job["fencing_token"]
            self.conn.commit()

            # Case 1: current_episode_id mismatch -> P0001 & FULL ROLLBACK
            cur.execute("update public.agent_states set current_episode_id = null where agent_id = 'nolan';")
            self.conn.commit()
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_complete_ai_text_job(%s, 'worker-a', %s, %s::jsonb, true);",
                    (jid, tok, json.dumps({"ideas": []})),
                )
            self.assertEqual(cm.exception.sqlstate, "P0001")
            self.assertIn("AI_TEXT_AGENT_STATE_NOT_FOUND", str(cm.exception))
            self.conn.rollback()

            # Verify job is STILL running and lease STILL leased (rollback succeeded!)
            cur.execute("select status from public.worker_jobs where id = %s;", (jid,))
            self.assertEqual(cur.fetchone()["status"], "running")
            cur.execute("select status from public.worker_resource_leases where resource_key = 'heavy_compute';")
            self.assertEqual(cur.fetchone()["status"], "leased")

            # Case 2: Invalid agent_id in payload -> P0001 & FULL ROLLBACK
            cur.execute(
                "update public.worker_jobs set payload_json = %s::jsonb where id = %s;",
                (json.dumps({"agent_id": "bogus"}), jid),
            )
            self.conn.commit()
            with self.assertRaises(psycopg.Error) as cm:
                cur.execute(
                    "select public.worker_complete_ai_text_job(%s, 'worker-a', %s, %s::jsonb, true);",
                    (jid, tok, json.dumps({"ideas": []})),
                )
            self.assertEqual(cm.exception.sqlstate, "P0001")
            self.assertIn("INVALID_AI_TEXT_AGENT", str(cm.exception))
            self.conn.rollback()

            cur.execute("select status from public.worker_jobs where id = %s;", (jid,))
            self.assertEqual(cur.fetchone()["status"], "running")

            # Case 3: Restore valid agent_id & current_episode_id -> succeeds cleanly
            cur.execute(
                "update public.worker_jobs set payload_json = %s::jsonb where id = %s;",
                (json.dumps({"agent_id": "nolan"}), jid),
            )
            cur.execute("update public.agent_states set current_episode_id = %s where agent_id = 'nolan';", (ep_id,))
            self.conn.commit()

            cur.execute(
                "select public.worker_complete_ai_text_job(%s, 'worker-a', %s, %s::jsonb, true) as res;",
                (jid, tok, json.dumps({"ideas": ["valid"]})),
            )
            res = cur.fetchone()["res"]
            self.assertEqual(res["status"], "completed")
            self.assertEqual(res["resource_status"], "free")
            self.conn.commit()

            cur.execute("select state from public.agent_states where agent_id = 'nolan';")
            self.assertEqual(cur.fetchone()["state"], "waiting_approval")

    # ------------------------------------------------------------------
    # Section 6: 8 Real Multi-Connection Parallel Concurrency Tests
    # ------------------------------------------------------------------

    def _run_concurrent(self, callables: list[Any]) -> list[tuple[str, Any]]:
        barrier = threading.Barrier(len(callables))

        def _runner(fn: Any) -> tuple[str, Any]:
            conn = _connect(self.dsn)
            try:
                barrier.wait(timeout=10)
                val = fn(conn)
                conn.commit()
                return ("ok", val)
            except Exception as exc:  # noqa: BLE001
                conn.rollback()
                sqlstate = getattr(exc, "sqlstate", type(exc).__name__)
                return ("err", (sqlstate, str(exc)))
            finally:
                conn.close()

        with ThreadPoolExecutor(max_workers=len(callables)) as ex:
            futures = [ex.submit(_runner, fn) for fn in callables]
            results = [f.result(timeout=30) for f in futures]

        for kind, val in results:
            if kind == "err":
                self.assertNotEqual(
                    val[0],
                    "40P01",
                    f"DEADLOCK DETECTED (40P01): {val[1]}",
                )
        return results

    def test_08_concurrency_all_8_scenarios_zero_deadlock(self) -> None:
        # Scenario 1: enqueue vs claim_heavy & complete_render (5 parallel rounds)
        for rnd in range(5):
            channels = _reset_test_data(self.conn)
            ep_id = _insert_episode(
                self.conn,
                channels["distriklol"],
                200 + rnd,
                status="producing_audio",
                audio_url=f"storage://curiohouse-media/distriklol/ep/audio/final_audio.mp3",
            )
            with self.conn.cursor() as cur:
                cur.execute("select public.worker_enqueue_job(%s, 'render', '{}'::jsonb);", (ep_id,))
                cur.execute("select public.worker_claim_heavy_job('worker-r', array['render'], 90) as res;")
                rjob = cur.fetchone()["res"]
                self.conn.commit()
            uri = f"storage://curiohouse-media/distriklol/{ep_id}/video/final_video.mp4"

            self._run_concurrent(
                [
                    lambda c: c.execute("select public.worker_enqueue_job(%s, 'render', '{}'::jsonb);", (ep_id,)).fetchone(),
                    lambda c: c.execute("select public.worker_claim_heavy_job('worker-x', array['render'], 90);").fetchone(),
                    lambda c: c.execute(
                        "select public.worker_complete_render_job(%s, 'worker-r', %s, %s, true);",
                        (rjob["id"], rjob["fencing_token"], uri),
                    ).fetchone(),
                ]
            )

        # Scenario 2: Dual worker_claim_heavy_job concurrent (5 rounds -> exactly 1 wins)
        for rnd in range(5):
            channels = _reset_test_data(self.conn)
            ep_id = _insert_episode(self.conn, channels["distriklol"], 300 + rnd, status="draft")
            with self.conn.cursor() as cur:
                cur.execute(
                    "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                    (ep_id, json.dumps({"agent_id": "nolan"})),
                )
                self.conn.commit()
            res = self._run_concurrent(
                [
                    lambda c: c.execute("select public.worker_claim_heavy_job('worker-1', array['ai_text'], 90) as r;").fetchone()["r"],
                    lambda c: c.execute("select public.worker_claim_heavy_job('worker-2', array['ai_text'], 90) as r;").fetchone()["r"],
                ]
            )
            winners = [val for kind, val in res if kind == "ok" and val is not None]
            self.assertEqual(len(winners), 1, f"Expected exactly 1 heavy claim winner, got {res}")

        # Scenario 3: complete_render vs cancel_job (5 rounds)
        for rnd in range(5):
            channels = _reset_test_data(self.conn)
            ep_id = _insert_episode(
                self.conn,
                channels["distriklol"],
                400 + rnd,
                status="producing_audio",
                audio_url="storage://curiohouse-media/distriklol/ep/audio/final_audio.mp3",
            )
            with self.conn.cursor() as cur:
                cur.execute("select public.worker_enqueue_job(%s, 'render', '{}'::jsonb);", (ep_id,))
                cur.execute("select public.worker_claim_heavy_job('worker-r', array['render'], 90) as res;")
                rjob = cur.fetchone()["res"]
                self.conn.commit()
            uri = f"storage://curiohouse-media/distriklol/{ep_id}/video/final_video.mp4"
            res = self._run_concurrent(
                [
                    lambda c: c.execute(
                        "select public.worker_complete_render_job(%s, 'worker-r', %s, %s, true);",
                        (rjob["id"], rjob["fencing_token"], uri),
                    ).fetchone(),
                    lambda c: c.execute("select public.worker_cancel_job(%s, 'race cancel');", (rjob["id"],)).fetchone(),
                ]
            )
            ok_count = sum(1 for k, _ in res if k == "ok")
            self.assertEqual(ok_count, 1, f"Exactly 1 of complete/cancel must win: {res}")

        # Scenario 4: cancel_job vs recover_stale_jobs (5 rounds)
        for rnd in range(5):
            channels = _reset_test_data(self.conn)
            ep_id = _insert_episode(self.conn, channels["distriklol"], 500 + rnd, status="draft")
            with self.conn.cursor() as cur:
                cur.execute(
                    "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                    (ep_id, json.dumps({"agent_id": "nolan"})),
                )
                cur.execute("select public.worker_claim_heavy_job('worker-a', array['ai_text'], 90) as res;")
                job = cur.fetchone()["res"]
                cur.execute(
                    "update public.worker_resource_leases set lease_expires_at = now() - interval '30 seconds' where resource_key='heavy_compute';"
                )
                self.conn.commit()
            self._run_concurrent(
                [
                    lambda c: c.execute("select public.worker_cancel_job(%s, 'race');", (job["id"],)).fetchone(),
                    lambda c: c.execute("select public.worker_recover_stale_jobs(90);").fetchone(),
                ]
            )
            with self.conn.cursor() as cur:
                cur.execute("select status from public.worker_resource_leases where resource_key='heavy_compute';")
                self.assertEqual(cur.fetchone()["status"], "quarantined")

        # Scenario 5: report_quarantine vs claim_heavy (5 rounds)
        for rnd in range(5):
            channels = _reset_test_data(self.conn)
            ep_id = _insert_episode(self.conn, channels["distriklol"], 600 + rnd, status="draft")
            with self.conn.cursor() as cur:
                cur.execute(
                    "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                    (ep_id, json.dumps({"agent_id": "nolan"})),
                )
                self.conn.commit()
            qid = str(uuid.uuid4())
            self._run_concurrent(
                [
                    lambda c: c.execute(
                        "select public.worker_report_quarantine('worker-q', %s, 'WAIT_ABANDONED');",
                        (qid,),
                    ).fetchone(),
                    lambda c: c.execute("select public.worker_claim_heavy_job('worker-a', array['ai_text'], 90);").fetchone(),
                ]
            )
            with self.conn.cursor() as cur:
                cur.execute("select status from public.worker_resource_leases where resource_key='heavy_compute';")
                self.assertEqual(cur.fetchone()["status"], "quarantined")

        # Scenario 6: report_quarantine vs studio_clear_quarantine (5 rounds)
        for rnd in range(5):
            _reset_test_data(self.conn)
            u1 = str(uuid.uuid4())
            u2 = str(uuid.uuid4())
            with self.conn.cursor() as cur:
                cur.execute("select public.worker_report_quarantine('worker-a', %s, 'INIT_Q');", (u1,))
                self.conn.commit()
            self._run_concurrent(
                [
                    lambda c: c.execute("select public.worker_report_quarantine('worker-b', %s, 'RACE_Q');", (u2,)).fetchone(),
                    lambda c: c.execute(
                        "select public.studio_clear_quarantine(%s, 1, 'CEO clear', true, 'sess-1');",
                        (u1,),
                    ).fetchone(),
                ]
            )
            # Consistent final state: either free (U2 arrived before Clear and was attached to U1) or quarantined(U2)
            with self.conn.cursor() as cur:
                cur.execute("select status, quarantine_id from public.worker_resource_leases where resource_key='heavy_compute';")
                row = cur.fetchone()
                self.assertIn(row["status"], ("free", "quarantined"))
                if row["status"] == "quarantined":
                    self.assertEqual(str(row["quarantine_id"]), u2)

        # Scenario 7: studio_reset_agents_idle vs claim_heavy (5 rounds)
        for rnd in range(5):
            channels = _reset_test_data(self.conn)
            ep_id = _insert_episode(self.conn, channels["distriklol"], 700 + rnd, status="draft")
            with self.conn.cursor() as cur:
                cur.execute(
                    "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                    (ep_id, json.dumps({"agent_id": "nolan"})),
                )
                self.conn.commit()
            res = self._run_concurrent(
                [
                    lambda c: c.execute("select public.studio_reset_agents_idle();").fetchone(),
                    lambda c: c.execute("select public.worker_claim_heavy_job('worker-a', array['ai_text'], 90);").fetchone(),
                ]
            )
            # Reset MUST fail (active queued/running job or leased resource); claim MUST succeed
            self.assertEqual(res[0][0], "err")
            self.assertEqual(res[0][1][0], "P0409")
            self.assertEqual(res[1][0], "ok")

        # Scenario 8: Dual worker_recover_stale_jobs concurrent on multi-episode stale jobs (5 rounds)
        for rnd in range(5):
            channels = _reset_test_data(self.conn)
            ep1 = _insert_episode(self.conn, channels["distriklol"], 800 + rnd, status="script_approved")
            ep2 = _insert_episode(self.conn, channels["lunavault"], 800 + rnd, status="draft")
            with self.conn.cursor() as cur:
                cur.execute("select public.worker_enqueue_job(%s, 'audio', '{}'::jsonb);", (ep1,))
                cur.execute(
                    "select public.worker_enqueue_job(%s, 'ai_text', %s::jsonb);",
                    (ep2, json.dumps({"agent_id": "nolan"})),
                )
                cur.execute("select public.worker_claim_light_job('worker-l', array['audio']);")
                cur.execute("select public.worker_claim_heavy_job('worker-h', array['ai_text'], 90);")
                cur.execute("update public.worker_jobs set heartbeat_at = now() - interval '120 seconds';")
                cur.execute(
                    "update public.worker_resource_leases set lease_expires_at = now() - interval '30 seconds' where resource_key='heavy_compute';"
                )
                self.conn.commit()
            res = self._run_concurrent(
                [
                    lambda c: c.execute("select public.worker_recover_stale_jobs(90) as r;").fetchone()["r"],
                    lambda c: c.execute("select public.worker_recover_stale_jobs(90) as r;").fetchone()["r"],
                ]
            )
            total_recovered = sum(
                (v["requeued_count"] + v["failed_count"]) for k, v in res if k == "ok"
            )
            self.assertEqual(total_recovered, 2, f"Expected exactly 2 total recovered jobs across both sweepers: {res}")


if __name__ == "__main__":
    unittest.main()
