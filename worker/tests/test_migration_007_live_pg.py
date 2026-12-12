"""Milestone 3.5C Step 3A — Live Disposable PostgreSQL 16 Validation for Migration 007.

Executes Migrations 001 -> 007 against a clean, disposable local PostgreSQL 16
database (refuses any remote `supabase.co` host) and validates:
  1. Fresh migration 001 -> 007, unambiguous `pg_proc` signatures, RLS, and `service_role`-only grants.
  2. Successful atomic finalization for ALL 4 agents (Nolan, Tifa, Rohan, Evelyn).
  3. Duplicate finalization idempotent replay without rewriting domain tables.
  4. Invalid fencing token & wrong worker rejected with 0 domain/job mutations.
  5. Expired lease rejected with 0 domain/job mutations.
  6. `p_process_confirmed_stopped = false` rejected before any mutation.
  7. Domain persistence failure rolls back the entire transaction atomically.
  8. `agent_states` row_count <> 1 rolls back domain persistence, job completion, and lease.
  9. Worker presence heartbeat & server-authoritative 90-second offline threshold.
  10. Parallel concurrency & deadlock (`40P01`) regression.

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
class TestMigration007LivePostgreSQL16(unittest.TestCase):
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

            # Seed channels & 7 agents (mirroring supabase/seed.sql)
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
        """Resets mutable tables cleanly between tests and returns (distriklol_channel_id, ep_id)."""
        with self._connect() as conn:
            conn.execute(
                """
                update public.worker_resource_leases
                set status = 'free', holder_worker_id = null, holder_job_id = null,
                    lease_expires_at = null, quarantine_id = null, quarantine_reason = null,
                    quarantined_at = null
                where resource_key = 'heavy_compute';
                """
            )
            conn.execute("delete from public.worker_jobs;")
            conn.execute("delete from public.ideas_ledger;")
            conn.execute("delete from public.episodes;")
            conn.execute("delete from public.worker_presence;")
            conn.execute(
                "update public.agent_states set state = 'idle', bubble_text = '', current_episode_id = null;"
            )
            ch = conn.execute(
                "select id from public.channels where slug = 'distriklol';"
            ).fetchone()
            assert ch is not None
            ep = conn.execute(
                """
                insert into public.episodes (channel_id, episode_number, status)
                values (%s, 1, 'draft')
                returning id;
                """,
                (ch["id"],),
            ).fetchone()
            assert ep is not None
            return str(ch["id"]), str(ep["id"])

    def _enqueue_and_claim(
        self,
        conn: Any,
        *,
        ep_id: str,
        agent_id: str,
        worker_id: str = "worker-pg16-1",
    ) -> dict[str, Any]:
        enq = conn.execute(
            "select public.worker_enqueue_job(%s::uuid, 'ai_text', %s::jsonb) as res;",
            (
                ep_id,
                json.dumps(
                    {
                        "agent_id": agent_id,
                        "config_snapshot": {
                            "agent_id": agent_id,
                            "system_prompt": "sys",
                            "user_prompt": "usr",
                            "model": "DEFAULT",
                        },
                    }
                ),
            ),
        ).fetchone()
        assert enq is not None
        claimed = conn.execute(
            "select public.worker_claim_heavy_job(%s, array['ai_text'], 90) as res;",
            (worker_id,),
        ).fetchone()
        assert claimed is not None and claimed["res"] is not None
        return dict(claimed["res"])

    # ------------------------------------------------------------------
    # 1. Catalog, Unambiguous Signatures, RLS & Privileges
    # ------------------------------------------------------------------
    def test_01_fresh_migrations_001_to_007_pg_proc_unambiguous_and_rls_grants(self) -> None:
        with self._connect() as conn:
            # Verify Migration 006 5-arg overload stays removed & 7-arg intact
            row = conn.execute(
                """
                select
                  to_regprocedure('public.worker_complete_render_job(uuid, text, text, jsonb, text)') as old_5arg,
                  to_regprocedure('public.worker_complete_ai_text_job(uuid, text, bigint, jsonb, boolean, text, text)') as m006_complete,
                  to_regprocedure('public.worker_complete_ai_text_job_atomic(uuid, text, bigint, jsonb, jsonb, boolean, text, text)') as m007_atomic,
                  to_regprocedure('public.worker_report_presence(text, text, boolean)') as m007_presence,
                  to_regprocedure('public.worker_get_presence_status(text, integer)') as m007_presence_get;
                """
            ).fetchone()
            assert row is not None
            self.assertIsNone(row["old_5arg"])
            self.assertIsNotNone(row["m006_complete"])
            self.assertIsNotNone(row["m007_atomic"])
            self.assertIsNotNone(row["m007_presence"])
            self.assertIsNotNone(row["m007_presence_get"])

            # Verify no ambiguous overloads for the 3 new Migration 007 functions
            for fn_name in (
                "worker_report_presence",
                "worker_get_presence_status",
                "worker_complete_ai_text_job_atomic",
            ):
                cnt = conn.execute(
                    """
                    select count(*) as c
                    from pg_proc p
                    join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname = %s;
                    """,
                    (fn_name,),
                ).fetchone()
                self.assertEqual(cnt["c"], 1, f"Expected exactly 1 overload for {fn_name}")

            # Verify RLS enabled on worker_presence
            rls = conn.execute(
                """
                select relrowsecurity
                from pg_class c
                join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public' and c.relname = 'worker_presence';
                """
            ).fetchone()
            self.assertTrue(rls["relrowsecurity"])

            # Verify table privileges: anon/authenticated NONE; service_role SELECT/INSERT/UPDATE (NO DELETE)
            for role_name in ("anon", "authenticated"):
                for priv in ("SELECT", "INSERT", "UPDATE", "DELETE"):
                    has_p = conn.execute(
                        "select has_table_privilege(%s, 'public.worker_presence', %s) as ok;",
                        (role_name, priv),
                    ).fetchone()
                    self.assertFalse(has_p["ok"], f"{role_name} must NOT have {priv} on worker_presence")

            for priv, expected in (("SELECT", True), ("INSERT", True), ("UPDATE", True), ("DELETE", False)):
                has_p = conn.execute(
                    "select has_table_privilege('service_role', 'public.worker_presence', %s) as ok;",
                    (priv,),
                ).fetchone()
                self.assertEqual(has_p["ok"], expected)

            # Verify function EXECUTE privileges: service_role ONLY
            for sig in (
                "public.worker_report_presence(text, text, boolean)",
                "public.worker_get_presence_status(text, integer)",
                "public.worker_complete_ai_text_job_atomic(uuid, text, bigint, jsonb, jsonb, boolean, text, text)",
            ):
                self.assertTrue(
                    conn.execute(
                        "select has_function_privilege('service_role', %s, 'EXECUTE') as ok;",
                        (sig,),
                    ).fetchone()["ok"]
                )
                for role_name in ("public", "anon", "authenticated"):
                    self.assertFalse(
                        conn.execute(
                            "select has_function_privilege(%s, %s, 'EXECUTE') as ok;",
                            (role_name, sig),
                        ).fetchone()["ok"],
                        f"{role_name} must NOT execute {sig}",
                    )

    # ------------------------------------------------------------------
    # 2. Successful Atomic Finalization for ALL 4 Agents
    # ------------------------------------------------------------------
    def test_02_successful_atomic_finalization_all_four_agents(self) -> None:
        ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            # --- 1. NOLAN (draft -> researching + ideas_ledger batch insert) ---
            j_nolan = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="nolan")
            res_n = conn.execute(
                """
                select public.worker_complete_ai_text_job_atomic(
                  %s::uuid, 'worker-pg16-1', %s::bigint, %s::jsonb, %s::jsonb, true, 'antigravity_cli', 'nolan done'
                ) as res;
                """,
                (
                    j_nolan["id"],
                    j_nolan["fencing_token"],
                    json.dumps({"ideas": [{"title": "Ide A"}]}),
                    json.dumps(
                        {
                            "agent_id": "nolan",
                            "ideas": [
                                {"title": "Ide Kiko Warung", "summary": "Ringkasan 1", "source_url": None},
                                {"title": "Ide Bara Motor", "summary": "Ringkasan 2", "source_url": "https://youtu.be/abc"},
                                {"title": "Ide Pak Kumis", "summary": "Ringkasan 3", "source_url": None},
                            ],
                        }
                    ),
                ),
            ).fetchone()["res"]
            self.assertEqual(res_n["status"], "completed")
            self.assertEqual(res_n["episode_status"], "researching")
            self.assertEqual(res_n["ideas_inserted"], 3)
            self.assertEqual(res_n["resource_status"], "free")
            self.assertFalse(res_n["idempotent_replay"])

            ideas = conn.execute(
                "select id, title, status from public.ideas_ledger where channel_id = %s order by title;",
                (ch_id,),
            ).fetchall()
            self.assertEqual(len(ideas), 3)
            chosen_idea_id = str(ideas[0]["id"])
            self.assertEqual(
                conn.execute("select state from public.agent_states where agent_id = 'nolan';").fetchone()["state"],
                "waiting_approval",
            )

            # --- 2. TIFA (researching -> scripting + hooks_json, selected_script, scores, idea selected) ---
            j_tifa = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="tifa")
            hooks = [
                {"label": "A", "text": "Hook A", "score": 88, "rationale": "r1", "isWinner": True},
                {"label": "B", "text": "Hook B", "score": 80, "rationale": "r2", "isWinner": False},
                {"label": "C", "text": "Hook C", "score": 75, "rationale": "r3", "isWinner": False},
            ]
            res_t = conn.execute(
                """
                select public.worker_complete_ai_text_job_atomic(
                  %s::uuid, 'worker-pg16-1', %s::bigint, %s::jsonb, %s::jsonb, true, 'antigravity_cli', null
                ) as res;
                """,
                (
                    j_tifa["id"],
                    j_tifa["fencing_token"],
                    json.dumps({"fullScript": "Naskah lengkap Kiko..."}),
                    json.dumps(
                        {
                            "agent_id": "tifa",
                            "hooks_json": hooks,
                            "selected_script": "Naskah lengkap Kiko di warung.",
                            "hook_score": 88,
                            "hype_score": 85,
                            "idea_id": chosen_idea_id,
                        }
                    ),
                ),
            ).fetchone()["res"]
            self.assertEqual(res_t["episode_status"], "scripting")
            ep_t = conn.execute(
                "select status, selected_script, hook_score, hype_score, jsonb_array_length(hooks_json) as hl from public.episodes where id = %s;",
                (ep_id,),
            ).fetchone()
            self.assertEqual(ep_t["status"], "scripting")
            self.assertEqual(ep_t["hl"], 3)
            self.assertEqual(ep_t["hook_score"], 88)
            self.assertEqual(
                conn.execute("select status from public.ideas_ledger where id = %s;", (chosen_idea_id,)).fetchone()["status"],
                "selected",
            )

            # --- 3. ROHAN (scripting -> waiting_script_approval + storyboard_json) ---
            j_rohan = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="rohan")
            scenes = [
                {"timeRange": "0-2s", "durationSec": 2, "location": "warung", "character": "Kiko"},
                {"timeRange": "2-4s", "durationSec": 2, "location": "warung", "character": "Bara"},
                {"timeRange": "4-6s", "durationSec": 2, "location": "pos", "character": "Pak Kumis"},
            ]
            res_r = conn.execute(
                """
                select public.worker_complete_ai_text_job_atomic(
                  %s::uuid, 'worker-pg16-1', %s::bigint, %s::jsonb, %s::jsonb, true, 'antigravity_cli', null
                ) as res;
                """,
                (
                    j_rohan["id"],
                    j_rohan["fencing_token"],
                    json.dumps({"scenes": scenes}),
                    json.dumps({"agent_id": "rohan", "storyboard_json": scenes}),
                ),
            ).fetchone()["res"]
            self.assertEqual(res_r["episode_status"], "waiting_script_approval")
            ep_r = conn.execute(
                "select status, jsonb_array_length(storyboard_json) as sl from public.episodes where id = %s;",
                (ep_id,),
            ).fetchone()
            self.assertEqual(ep_r["status"], "waiting_script_approval")
            self.assertEqual(ep_r["sl"], 3)

            # --- 4. EVELYN (rendering + video_url -> waiting_final_approval + captions_json) ---
            conn.execute(
                "update public.episodes set status = 'rendering', video_url = 'storage://curiohouse-media/distriklol/ep/v.mp4' where id = %s;",
                (ep_id,),
            )
            j_evelyn = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="evelyn")
            captions = [
                {"platform": "youtube_shorts", "title": "Judul YT", "caption": "Cap YT", "hashtags": ["#shorts"]},
                {"platform": "tiktok", "caption": "Cap TT", "hashtags": ["#fyp"]},
                {"platform": "instagram_reels", "caption": "Cap IG", "hashtags": ["#reels"]},
                {"platform": "facebook_reels", "caption": "Cap FB", "hashtags": ["#fb"]},
            ]
            res_e = conn.execute(
                """
                select public.worker_complete_ai_text_job_atomic(
                  %s::uuid, 'worker-pg16-1', %s::bigint, %s::jsonb, %s::jsonb, true, 'antigravity_cli', null
                ) as res;
                """,
                (
                    j_evelyn["id"],
                    j_evelyn["fencing_token"],
                    json.dumps({"platforms": captions}),
                    json.dumps({"agent_id": "evelyn", "captions_json": captions}),
                ),
            ).fetchone()["res"]
            self.assertEqual(res_e["episode_status"], "waiting_final_approval")
            ep_e = conn.execute(
                "select status, jsonb_array_length(captions_json) as cl from public.episodes where id = %s;",
                (ep_id,),
            ).fetchone()
            self.assertEqual(ep_e["status"], "waiting_final_approval")
            self.assertEqual(ep_e["cl"], 4)

    # ------------------------------------------------------------------
    # 3. Duplicate Finalization Idempotent Replay (Zero Domain Rewrite)
    # ------------------------------------------------------------------
    def test_03_duplicate_finalization_idempotent_replay_without_rewriting_domain(self) -> None:
        ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            job = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="nolan")
            domain_payload = {
                "agent_id": "nolan",
                "ideas": [{"title": "Unique Idea 1", "summary": "S1", "source_url": None}],
            }
            first = conn.execute(
                "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-pg16-1', %s::bigint, '{}'::jsonb, %s::jsonb, true) as res;",
                (job["id"], job["fencing_token"], json.dumps(domain_payload)),
            ).fetchone()["res"]
            self.assertFalse(first["idempotent_replay"])
            self.assertEqual(first["ideas_inserted"], 1)

            # Replay with DIFFERENT domain payload -> MUST be idempotent and NOT insert new idea!
            replay = conn.execute(
                "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-pg16-1', %s::bigint, '{}'::jsonb, %s::jsonb, true) as res;",
                (
                    job["id"],
                    job["fencing_token"],
                    json.dumps(
                        {
                            "agent_id": "nolan",
                            "ideas": [{"title": "Should Never Be Inserted On Replay", "summary": "S2"}],
                        }
                    ),
                ),
            ).fetchone()["res"]
            self.assertTrue(replay["idempotent_replay"])
            self.assertEqual(replay["ideas_inserted"], 0)
            count = conn.execute(
                "select count(*) as c from public.ideas_ledger where channel_id = %s;",
                (ch_id,),
            ).fetchone()["c"]
            self.assertEqual(count, 1)

    # ------------------------------------------------------------------
    # 4. Invalid Fencing Token & Wrong Worker Rejected
    # ------------------------------------------------------------------
    def test_04_invalid_fencing_token_and_wrong_worker_rejected_with_zero_mutation(self) -> None:
        ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            job = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="nolan")
            payload = json.dumps(
                {"agent_id": "nolan", "ideas": [{"title": "Blocked Token Idea", "summary": "S"}]}
            )

            with self.assertRaises(psycopg.Error) as ctx_tok:
                conn.execute(
                    "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-pg16-1', %s::bigint, '{}'::jsonb, %s::jsonb, true);",
                    (job["id"], job["fencing_token"] + 99, payload),
                )
            self.assertEqual(ctx_tok.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_STALE_FENCING_TOKEN", str(ctx_tok.exception))

            with self.assertRaises(psycopg.Error) as ctx_worker:
                conn.execute(
                    "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-other', %s::bigint, '{}'::jsonb, %s::jsonb, true);",
                    (job["id"], job["fencing_token"], payload),
                )
            self.assertEqual(ctx_worker.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_STALE_FENCING_TOKEN", str(ctx_worker.exception))

            self.assertEqual(
                conn.execute("select count(*) as c from public.ideas_ledger where channel_id = %s;", (ch_id,)).fetchone()["c"],
                0,
            )
            self.assertEqual(
                conn.execute("select status from public.worker_jobs where id = %s;", (job["id"],)).fetchone()["status"],
                "running",
            )

    # ------------------------------------------------------------------
    # 5. Expired Lease Rejected with Zero Domain or Job Mutation
    # ------------------------------------------------------------------
    def test_05_expired_lease_rejected_with_zero_mutation(self) -> None:
        ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            job = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="nolan")
            payload = json.dumps(
                {"agent_id": "nolan", "ideas": [{"title": "Blocked Expired Idea", "summary": "S"}]}
            )

            conn.execute(
                "update public.worker_resource_leases set lease_expires_at = now() - interval '5 seconds' where resource_key = 'heavy_compute';"
            )
            with self.assertRaises(psycopg.Error) as ctx_exp:
                conn.execute(
                    "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-pg16-1', %s::bigint, '{}'::jsonb, %s::jsonb, true);",
                    (job["id"], job["fencing_token"], payload),
                )
            self.assertEqual(ctx_exp.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_STALE_FENCING_TOKEN", str(ctx_exp.exception))

            self.assertEqual(
                conn.execute("select count(*) as c from public.ideas_ledger where channel_id = %s;", (ch_id,)).fetchone()["c"],
                0,
            )
            self.assertEqual(
                conn.execute("select status from public.worker_jobs where id = %s;", (job["id"],)).fetchone()["status"],
                "running",
            )

    # ------------------------------------------------------------------
    # 6. Process Confirmation False Rejected Before Any Mutation
    # ------------------------------------------------------------------
    def test_06_process_confirmed_stopped_false_rejected_before_mutation(self) -> None:
        ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            job = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="nolan")
            payload = json.dumps(
                {"agent_id": "nolan", "ideas": [{"title": "Blocked Unstopped Idea", "summary": "S"}]}
            )

            with self.assertRaises(psycopg.Error) as ctx_stop:
                conn.execute(
                    "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-pg16-1', %s::bigint, '{}'::jsonb, %s::jsonb, false);",
                    (job["id"], job["fencing_token"], payload),
                )
            self.assertEqual(ctx_stop.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED", str(ctx_stop.exception))

            self.assertEqual(
                conn.execute("select count(*) as c from public.ideas_ledger where channel_id = %s;", (ch_id,)).fetchone()["c"],
                0,
            )
            self.assertEqual(
                conn.execute("select status from public.worker_jobs where id = %s;", (job["id"],)).fetchone()["status"],
                "running",
            )

    # ------------------------------------------------------------------
    # 7. Domain Persistence Failure Rolls Back Entire Transaction
    # ------------------------------------------------------------------
    def test_07_domain_persistence_failure_rolls_back_atomically(self) -> None:
        ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            # (7A) Nolan duplicate 100% -> CONFLICT_DUPLICATE_IDEAS rolls back everything
            conn.execute(
                "insert into public.ideas_ledger (channel_id, title, summary) values (%s, 'Already Exists', 'Old');",
                (ch_id,),
            )
            j_nolan = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="nolan")
            with self.assertRaises(psycopg.Error) as ctx_dup:
                conn.execute(
                    "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-pg16-1', %s::bigint, '{}'::jsonb, %s::jsonb, true);",
                    (
                        j_nolan["id"],
                        j_nolan["fencing_token"],
                        json.dumps({"agent_id": "nolan", "ideas": [{"title": "  already exists  ", "summary": "New"}]}),
                    ),
                )
            self.assertEqual(ctx_dup.exception.sqlstate, "P0409")
            self.assertIn("CONFLICT_DUPLICATE_IDEAS", str(ctx_dup.exception))
            self.assertEqual(
                conn.execute("select status from public.worker_jobs where id = %s;", (j_nolan["id"],)).fetchone()["status"],
                "running",
            )
            self.assertEqual(
                conn.execute("select status from public.episodes where id = %s;", (ep_id,)).fetchone()["status"],
                "draft",
            )
            self.assertEqual(
                conn.execute("select status from public.worker_resource_leases where resource_key = 'heavy_compute';").fetchone()["status"],
                "leased",
            )

            # (7B) Tifa invalid idea_id -> P0002 IDEA_NOT_FOUND rolls back episodes update!
            ch_id2, ep_id2 = self._reset_state()
            j_tifa = self._enqueue_and_claim(conn, ep_id=ep_id2, agent_id="tifa")
            hooks = [
                {"label": "A", "text": "H1", "score": 85, "rationale": "r1", "isWinner": True},
                {"label": "B", "text": "H2", "score": 80, "rationale": "r2", "isWinner": False},
                {"label": "C", "text": "H3", "score": 75, "rationale": "r3", "isWinner": False},
            ]
            with self.assertRaises(psycopg.Error) as ctx_idea:
                conn.execute(
                    "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-pg16-1', %s::bigint, '{}'::jsonb, %s::jsonb, true);",
                    (
                        j_tifa["id"],
                        j_tifa["fencing_token"],
                        json.dumps(
                            {
                                "agent_id": "tifa",
                                "hooks_json": hooks,
                                "selected_script": "Should rollback script",
                                "hook_score": 85,
                                "hype_score": 80,
                                "idea_id": "99999999-9999-4999-8999-999999999999",
                            }
                        ),
                    ),
                )
            self.assertEqual(ctx_idea.exception.sqlstate, "P0002")
            ep_after = conn.execute(
                "select status, selected_script from public.episodes where id = %s;",
                (ep_id2,),
            ).fetchone()
            self.assertEqual(ep_after["status"], "draft")
            self.assertIsNone(ep_after["selected_script"])
            self.assertEqual(
                conn.execute("select status from public.worker_jobs where id = %s;", (j_tifa["id"],)).fetchone()["status"],
                "running",
            )
            self.assertEqual(
                conn.execute("select status from public.worker_resource_leases where resource_key = 'heavy_compute';").fetchone()["status"],
                "leased",
            )

    # ------------------------------------------------------------------
    # 8. Agent State Row Count <> 1 Rolls Back Domain, Job, and Lease
    # ------------------------------------------------------------------
    def test_08_agent_state_row_count_not_one_rolls_back_atomically(self) -> None:
        _ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            j_nolan = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="nolan")
            conn.execute("update public.agent_states set current_episode_id = null where agent_id = 'nolan';")
            with self.assertRaises(psycopg.Error) as ctx_ag:
                conn.execute(
                    "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-pg16-1', %s::bigint, '{}'::jsonb, %s::jsonb, true);",
                    (
                        j_nolan["id"],
                        j_nolan["fencing_token"],
                        json.dumps({"agent_id": "nolan", "ideas": [{"title": "Must Rollback Idea", "summary": "S"}]}),
                    ),
                )
            self.assertEqual(ctx_ag.exception.sqlstate, "P0001")
            self.assertIn("AI_TEXT_AGENT_STATE_NOT_FOUND", str(ctx_ag.exception))
            self.assertEqual(
                conn.execute("select count(*) as c from public.ideas_ledger where title = 'Must Rollback Idea';").fetchone()["c"],
                0,
            )
            self.assertEqual(
                conn.execute("select status from public.episodes where id = %s;", (ep_id,)).fetchone()["status"],
                "draft",
            )
            self.assertEqual(
                conn.execute("select status from public.worker_jobs where id = %s;", (j_nolan["id"],)).fetchone()["status"],
                "running",
            )
            self.assertEqual(
                conn.execute("select status from public.worker_resource_leases where resource_key = 'heavy_compute';").fetchone()["status"],
                "leased",
            )

    # ------------------------------------------------------------------
    # 9. Worker Presence Heartbeat & 90-Second Offline Threshold
    # ------------------------------------------------------------------
    def test_09_worker_presence_heartbeat_and_90s_offline_threshold(self) -> None:
        _ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            job = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="nolan", worker_id="worker-pres-1")

            rep = conn.execute(
                "select public.worker_report_presence('worker-pres-1', 'online', false) as res;"
            ).fetchone()["res"]
            self.assertTrue(rep["is_online"])
            self.assertEqual(rep["effective_status"], "online")
            self.assertEqual(rep["offline_threshold_seconds"], 90)

            # Presence MUST NOT alter job, lease, episode, or agent_states
            self.assertEqual(
                conn.execute("select status from public.worker_jobs where id = %s;", (job["id"],)).fetchone()["status"],
                "running",
            )
            self.assertEqual(
                conn.execute("select status from public.worker_resource_leases where resource_key = 'heavy_compute';").fetchone()["status"],
                "leased",
            )

            # Fresh read -> still online
            fresh = conn.execute(
                "select public.worker_get_presence_status('worker-pres-1', 90) as res;"
            ).fetchone()["res"]
            self.assertTrue(fresh["found"])
            self.assertTrue(fresh["is_online"])
            self.assertEqual(fresh["effective_status"], "online")

            # Age last_seen_at past 90s while reported_status is still 'online' -> server MUST report offline!
            conn.execute(
                "update public.worker_presence set last_seen_at = now() - interval '91 seconds' where worker_id = 'worker-pres-1';"
            )
            stale = conn.execute(
                "select public.worker_get_presence_status('worker-pres-1', 90) as res;"
            ).fetchone()["res"]
            self.assertTrue(stale["found"])
            self.assertEqual(stale["reported_status"], "online")
            self.assertFalse(stale["is_online"])
            self.assertEqual(stale["effective_status"], "offline")

    # ------------------------------------------------------------------
    # 10. Parallel Concurrency & Deadlock Regression
    # ------------------------------------------------------------------
    def test_10_parallel_concurrency_and_deadlock_regression(self) -> None:
        ch_id, ep_id = self._reset_state()
        with self._connect() as conn:
            job = self._enqueue_and_claim(conn, ep_id=ep_id, agent_id="nolan", worker_id="worker-conc-1")

        barrier = threading.Barrier(4)
        deadlocks: list[str] = []
        complete_results: list[dict[str, Any]] = []
        lock = threading.Lock()

        payload = json.dumps(
            {"agent_id": "nolan", "ideas": [{"title": "Concurrent Idea 1", "summary": "S1"}]}
        )

        def _complete_worker() -> None:
            with self._connect() as c:
                barrier.wait(timeout=5.0)
                try:
                    r = c.execute(
                        "select public.worker_complete_ai_text_job_atomic(%s::uuid, 'worker-conc-1', %s::bigint, '{}'::jsonb, %s::jsonb, true) as res;",
                        (job["id"], job["fencing_token"], payload),
                    ).fetchone()["res"]
                    with lock:
                        complete_results.append(r)
                except pg_errors.DeadlockDetected as exc:
                    with lock:
                        deadlocks.append(str(exc))

        def _heartbeat_worker() -> None:
            with self._connect() as c:
                barrier.wait(timeout=5.0)
                try:
                    c.execute(
                        "select public.worker_heartbeat_heavy_job(%s::uuid, 'worker-conc-1', %s::bigint, 90);",
                        (job["id"], job["fencing_token"]),
                    )
                except pg_errors.DeadlockDetected as exc:
                    with lock:
                        deadlocks.append(str(exc))
                except pg_errors.RaiseException:
                    pass  # Expected P0409 if complete won first

        def _presence_worker() -> None:
            with self._connect() as c:
                barrier.wait(timeout=5.0)
                try:
                    c.execute("select public.worker_report_presence('worker-conc-1', 'busy', false);")
                except pg_errors.DeadlockDetected as exc:
                    with lock:
                        deadlocks.append(str(exc))

        with ThreadPoolExecutor(max_workers=4) as pool:
            futs = [
                pool.submit(_complete_worker),
                pool.submit(_complete_worker),
                pool.submit(_heartbeat_worker),
                pool.submit(_presence_worker),
            ]
            for f in futs:
                f.result()

        self.assertEqual(deadlocks, [], f"Deadlock detected: {deadlocks}")
        self.assertEqual(len(complete_results), 2)
        replays = [r["idempotent_replay"] for r in complete_results]
        self.assertEqual(sorted(replays), [False, True])
        with self._connect() as conn:
            self.assertEqual(
                conn.execute("select count(*) as c from public.ideas_ledger where channel_id = %s;", (ch_id,)).fetchone()["c"],
                1,
            )
            self.assertEqual(
                conn.execute("select status from public.worker_resource_leases where resource_key = 'heavy_compute';").fetchone()["status"],
                "free",
            )


if __name__ == "__main__":
    unittest.main()
