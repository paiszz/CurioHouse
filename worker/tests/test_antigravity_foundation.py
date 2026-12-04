"""Offline unit tests for Antigravity CLI Bridge foundation (Milestone 3.4 Step 2A).

Zero `agy` CLI invocations, zero network calls, zero AI credit usage,
and zero modifications to global host or Antigravity configuration.
"""

from __future__ import annotations

import json
import math
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from worker.src.antigravity import (
    COPYABLE_ENV_ALLOWLIST,
    DENIED_PERMISSION_RULES,
    REQUIRED_ENV_KEYS,
    AntigravityGenerateRequest,
    AntigravityGenerateResult,
    BridgeErrorCode,
    build_isolated_cli_env,
    build_session_settings,
    serialize_session_settings,
    write_session_settings,
)


def _make_valid_source_env() -> dict[str, str]:
    return {
        "SystemRoot": r"C:\Windows",
        "SystemDrive": "C:",
        "windir": r"C:\Windows",
        "ComSpec": r"C:\Windows\system32\cmd.exe",
        "OS": "Windows_NT",
        "PATHEXT": ".COM;.EXE;.BAT;.CMD",
        "PATH": r"C:\Windows\system32;C:\Tools",
        "NUMBER_OF_PROCESSORS": "16",
        "PROCESSOR_ARCHITECTURE": "AMD64",
        "ProgramData": r"C:\ProgramData",
        "ProgramFiles": r"C:\Program Files",
        "ProgramFiles(x86)": r"C:\Program Files (x86)",
        "CommonProgramFiles": r"C:\Program Files\Common Files",
        "CommonProgramW6432": r"C:\Program Files\Common Files",
        "ALLUSERSPROFILE": r"C:\ProgramData",
        "USERPROFILE": r"C:\Users\TestUser",
        "HOMEDRIVE": "C:",
        "HOMEPATH": r"\Users\TestUser",
        "APPDATA": r"C:\Users\TestUser\AppData\Roaming",
        "LOCALAPPDATA": r"C:\Users\TestUser\AppData\Local",
        "USERNAME": "TestUser",
        "USERDOMAIN": "TESTPC",
        "USERDOMAIN_ROAMINGPROFILE": "TESTPC",
        "COMPUTERNAME": "TESTPC",
        "LOGONSERVER": r"\\TESTPC",
        "SESSIONNAME": "Console",
        "TEMP": r"C:\OriginalTemp",
        "TMP": r"C:\OriginalTmp",
    }


class AntigravityTypesTests(unittest.TestCase):
    def test_valid_request_defaults_and_optional_fields(self) -> None:
        req = AntigravityGenerateRequest(
            prompt="Hasilkan JSON valid.",
            model="  gemini-4-hydrogen-low  ",
        )
        self.assertEqual(req.prompt, "Hasilkan JSON valid.")
        self.assertEqual(req.model, "gemini-4-hydrogen-low")
        self.assertIsNone(req.effort)
        self.assertIsNone(req.json_schema)
        self.assertEqual(req.generation_timeout_sec, 90)
        self.assertEqual(req.startup_timeout_sec, 20.0)
        self.assertEqual(req.outer_timeout_sec, 120.0)
        self.assertIsNone(req.cancel_event)
        self.assertIsNone(req.lease_lost_event)
        self.assertIsNone(req.temp_base_dir)

    def test_valid_request_with_all_optional_fields(self) -> None:
        cancel_evt = threading.Event()
        lease_evt = threading.Event()
        schema = {
            "type": "object",
            "properties": {"status": {"type": "string"}},
            "required": ["status"],
            "additionalProperties": False,
        }
        with tempfile.TemporaryDirectory() as tmp:
            req = AntigravityGenerateRequest(
                prompt="Test prompt",
                model="gemini-4-carbon-low",
                effort="HIGH",
                json_schema=schema,
                generation_timeout_sec=60,
                startup_timeout_sec=15.0,
                outer_timeout_sec=90.0,
                cancel_event=cancel_evt,
                lease_lost_event=lease_evt,
                temp_base_dir=Path(tmp),
            )
            self.assertEqual(req.effort, "high")
            self.assertEqual(req.json_schema, schema)
            self.assertIs(req.cancel_event, cancel_evt)
            self.assertIs(req.lease_lost_event, lease_evt)
            self.assertEqual(req.temp_base_dir, Path(tmp))

    def test_rejects_empty_or_whitespace_prompt(self) -> None:
        for bad_prompt in ("", "   ", "\n\t"):
            with self.assertRaises(ValueError):
                AntigravityGenerateRequest(prompt=bad_prompt, model="gemini-4-hydrogen-low")

    def test_rejects_empty_or_malformed_model(self) -> None:
        for bad_model in ("", "   ", "bad model with spaces", "-starts-with-dash"):
            with self.assertRaises(ValueError):
                AntigravityGenerateRequest(prompt="Halo", model=bad_model)

    def test_rejects_invalid_effort(self) -> None:
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                effort="ultra-invalid",
            )

    def test_rejects_zero_negative_bool_or_inconsistent_timeouts(self) -> None:
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                generation_timeout_sec=0,
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                generation_timeout_sec=-5,
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                startup_timeout_sec=0.0,
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                outer_timeout_sec=-1.0,
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                generation_timeout_sec=True,  # type: ignore[arg-type]
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                generation_timeout_sec=90,
                outer_timeout_sec=90.0,
            )

    def test_rejects_invalid_json_schema(self) -> None:
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                json_schema={},
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                json_schema=["not", "an", "object"],  # type: ignore[arg-type]
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateRequest(
                prompt="Halo",
                model="gemini-4-hydrogen-low",
                json_schema={"type": "object", "minimum": math.nan},
            )

    def test_result_contract_separates_cli_facts_and_bridge_measurements(self) -> None:
        ok_res = AntigravityGenerateResult(
            success=True,
            model_requested="gemini-4-hydrogen-low",
            model_reported=None,
            duration_ms=1234,
            cli_duration_ms=None,
            exit_code=0,
            content={"status": "success"},
            usage=None,
        )
        self.assertTrue(ok_res.success)
        self.assertIsNone(ok_res.model_reported)
        self.assertIsNone(ok_res.usage)
        self.assertEqual(ok_res.tool_errors, ())
        self.assertEqual(ok_res.tool_executed_done, ())

        # Successful result must satisfy all strict invariants
        with self.assertRaises(ValueError):
            AntigravityGenerateResult(
                success=True,
                model_requested="gemini-4-hydrogen-low",
                duration_ms=10,
                exit_code=1,
                content={"status": "success"},
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateResult(
                success=True,
                model_requested="gemini-4-hydrogen-low",
                duration_ms=10,
                exit_code=None,
                content={"status": "success"},
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateResult(
                success=True,
                model_requested="gemini-4-hydrogen-low",
                duration_ms=10,
                exit_code=0,
                content={"status": "success"},
                error_code=BridgeErrorCode.GUARDRAIL_VIOLATION,
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateResult(
                success=True,
                model_requested="gemini-4-hydrogen-low",
                duration_ms=10,
                exit_code=0,
                content={"status": "success"},
                error_message="Unexpected warning",
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateResult(
                success=True,
                model_requested="gemini-4-hydrogen-low",
                duration_ms=10,
                exit_code=0,
                content={"status": "success"},
                tool_errors=({"tool_name": "write_file", "message": "denied"},),
            )
        with self.assertRaises(ValueError):
            AntigravityGenerateResult(
                success=True,
                model_requested="gemini-4-hydrogen-low",
                duration_ms=10,
                exit_code=0,
                content={"status": "success"},
                tool_executed_done=("search_web",),
            )
        for empty_content in (None, "", "   ", {}):
            with self.assertRaises(ValueError):
                AntigravityGenerateResult(
                    success=True,
                    model_requested="gemini-4-hydrogen-low",
                    duration_ms=10,
                    exit_code=0,
                    content=empty_content,
                )
        for bad_type_content in ([], ["a"], (), ("a",), b"", b"raw", 123):
            with self.assertRaises(ValueError):
                AntigravityGenerateResult(
                    success=True,
                    model_requested="gemini-4-hydrogen-low",
                    duration_ms=10,
                    exit_code=0,
                    content=bad_type_content,  # type: ignore[arg-type]
                )
            with self.assertRaises(ValueError):
                AntigravityGenerateResult(
                    success=False,
                    model_requested="gemini-4-hydrogen-low",
                    duration_ms=10,
                    exit_code=1,
                    content=bad_type_content,  # type: ignore[arg-type]
                )


class AntigravitySettingsBuilderTests(unittest.TestCase):
    def test_settings_match_hardened_design(self) -> None:
        settings = build_session_settings()
        self.assertEqual(settings["agentMode"], "")
        self.assertEqual(settings["toolPermission"], "strict")
        self.assertFalse(settings["allowNonWorkspaceAccess"])
        self.assertTrue(settings["enableTerminalSandbox"])
        self.assertTrue(settings["disableSlashCommands"])
        self.assertFalse(settings["useG1Credits"])

        perms = settings["permissions"]
        self.assertEqual(perms["allow"], [])
        self.assertEqual(perms["ask"], [])
        self.assertEqual(
            perms["deny"],
            [
                "read_file(*)",
                "write_file(*)",
                "command(*)",
                "read_url(*)",
                "execute_url(*)",
                "mcp(*)",
            ],
        )
        self.assertEqual(tuple(perms["deny"]), DENIED_PERMISSION_RULES)

    def test_settings_are_deterministic_and_fresh_copies(self) -> None:
        first = build_session_settings()
        second = build_session_settings()
        self.assertEqual(first, second)
        first["permissions"]["deny"].append("extra(*)")
        self.assertNotEqual(first, second)
        self.assertEqual(serialize_session_settings(), serialize_session_settings())

    def test_write_session_settings_isolated_and_blocks_global_gemini_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            written = write_session_settings(run_dir)
            self.assertEqual(written.parent.resolve(), run_dir.resolve())
            self.assertTrue(written.is_file())
            parsed = json.loads(written.read_text(encoding="utf-8"))
            self.assertEqual(parsed, build_session_settings())

            # Reject invalid filenames (empty, NUL, Windows ':', traversal, separators, dot names)
            for bad_name in (
                "",
                "   ",
                "bad\x00name.json",
                "C:settings.json",
                "D:foo.json",
                "settings.json:ads",
                "../escape.json",
                "sub/a.json",
                ".",
                "..",
            ):
                with self.assertRaises(ValueError):
                    write_session_settings(run_dir, filename=bad_name)

            # Reject writing inside ~/.gemini
            fake_home = run_dir / "fake_home"
            fake_gemini_cli = fake_home / ".gemini" / "antigravity-cli"
            fake_gemini_cli.mkdir(parents=True, exist_ok=True)
            with mock.patch.object(Path, "home", return_value=fake_home):
                with self.assertRaises(ValueError):
                    write_session_settings(fake_gemini_cli)

    def test_write_session_settings_blocks_symlink_escape(self) -> None:
        with tempfile.TemporaryDirectory() as outer_tmp:
            outer_dir = Path(outer_tmp)
            run_dir = outer_dir / "run"
            run_dir.mkdir()
            outside_file = outer_dir / "outside_target.json"
            outside_file.write_text("ORIGINAL", encoding="utf-8")
            link_path = run_dir / "session_settings.json"

            symlink_created = False
            try:
                link_path.symlink_to(outside_file)
                symlink_created = True
            except (OSError, NotImplementedError):
                symlink_created = False

            if symlink_created:
                with self.assertRaises(ValueError):
                    write_session_settings(run_dir, filename="session_settings.json")
                self.assertEqual(outside_file.read_text(encoding="utf-8"), "ORIGINAL")
            else:
                with mock.patch.object(Path, "is_symlink", return_value=True):
                    with self.assertRaises(ValueError):
                        write_session_settings(run_dir, filename="session_settings.json")

    def test_write_session_settings_cleans_up_temp_file_on_write_failure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            with mock.patch("worker.src.antigravity.settings_builder.os.replace", side_effect=OSError("disk error")):
                with self.assertRaises(OSError):
                    write_session_settings(run_dir)
            self.assertEqual(list(run_dir.iterdir()), [])


class AntigravityEnvBuilderTests(unittest.TestCase):
    def test_only_allowlisted_keys_copied_and_secrets_never_inherited(self) -> None:
        sentinel_secret = "DUMMY_TEST_SECRET_VALUE_9999"
        source = _make_valid_source_env()
        source.update(
            {
                "SUPABASE_SECRET_KEY": sentinel_secret,
                "SUPABASE_SERVICE_ROLE_KEY": sentinel_secret,
                "SUPABASE_URL": "https://example.supabase.co",
                "GEMINI_API_KEY": sentinel_secret,
                "GROQ_API_KEY": sentinel_secret,
                "OPENROUTER_API_KEY": sentinel_secret,
                "CEO_PIN_HASH": sentinel_secret,
                "CEO_SESSION_SECRET": sentinel_secret,
                "WORKER_ID": "curiohouse-worker-1",
                "ANTIGRAVITY_CONVERSATION_ID": "conv-123",
                "ANTIGRAVITY_LS_ADDRESS": "127.0.0.1:9999",
                "CHROME_DEVTOOLS_MCP_JS": "some-path",
                "CUSTOM_RANDOM_TOKEN": sentinel_secret,
            }
        )
        original_snapshot = dict(source)

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            isolated = build_isolated_cli_env(run_dir, source_env=source)

            # Source mapping is never mutated
            self.assertEqual(source, original_snapshot)

            # Only allowlist + TEMP/TMP exist
            allowed_keys = set(COPYABLE_ENV_ALLOWLIST) | {"TEMP", "TMP"}
            self.assertTrue(set(isolated.keys()).issubset(allowed_keys))

            # Forbidden secret & session vars are absent
            for forbidden in (
                "SUPABASE_SECRET_KEY",
                "SUPABASE_SERVICE_ROLE_KEY",
                "SUPABASE_URL",
                "GEMINI_API_KEY",
                "GROQ_API_KEY",
                "OPENROUTER_API_KEY",
                "CEO_PIN_HASH",
                "CEO_SESSION_SECRET",
                "WORKER_ID",
                "ANTIGRAVITY_CONVERSATION_ID",
                "ANTIGRAVITY_LS_ADDRESS",
                "CHROME_DEVTOOLS_MCP_JS",
                "CUSTOM_RANDOM_TOKEN",
            ):
                self.assertNotIn(forbidden, isolated)

            # No secret value leaked anywhere in isolated env
            self.assertNotIn(sentinel_secret, isolated.values())

            # TEMP and TMP are overridden to run_dir
            resolved_run_dir = str(run_dir.resolve())
            self.assertEqual(isolated["TEMP"], resolved_run_dir)
            self.assertEqual(isolated["TMP"], resolved_run_dir)

    def test_case_insensitive_windows_key_matching(self) -> None:
        source = {
            "systemroot": r"C:\Windows",
            "path": r"C:\Windows\System32",
            "userprofile": r"C:\Users\TestUser",
            "localappdata": r"C:\Users\TestUser\AppData\Local",
        }
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            isolated = build_isolated_cli_env(run_dir, source_env=source)
            for req_key in REQUIRED_ENV_KEYS:
                self.assertIn(req_key, isolated)

    def test_empty_source_or_missing_required_keys_raises_without_leaking_values(self) -> None:
        sentinel_secret = "DO_NOT_LEAK_THIS_TOKEN_12345"
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            with self.assertRaises(ValueError) as ctx_empty:
                build_isolated_cli_env(run_dir, source_env={})
            msg_empty = str(ctx_empty.exception)
            for req_key in REQUIRED_ENV_KEYS:
                self.assertIn(req_key, msg_empty)

            partial_source = {
                "SystemRoot": r"C:\Windows",
                "GEMINI_API_KEY": sentinel_secret,
            }
            with self.assertRaises(ValueError) as ctx_partial:
                build_isolated_cli_env(run_dir, source_env=partial_source)
            msg_partial = str(ctx_partial.exception)
            self.assertNotIn(sentinel_secret, msg_partial)
            self.assertIn("PATH", msg_partial)
            self.assertIn("USERPROFILE", msg_partial)
            self.assertIn("LOCALAPPDATA", msg_partial)

    def test_duplicate_case_insensitive_keys_conflict_vs_identical(self) -> None:
        secret_a = "SECRET_VAL_A_999"
        secret_b = "SECRET_VAL_B_888"
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)

            # Conflicting values for same case-insensitive key -> rejected without leaking values
            conflicting = _make_valid_source_env()
            conflicting["path"] = secret_b
            conflicting["PATH"] = secret_a
            with self.assertRaises(ValueError) as ctx_conflict:
                build_isolated_cli_env(run_dir, source_env=conflicting)
            err_msg = str(ctx_conflict.exception)
            self.assertIn("PATH", err_msg.upper())
            self.assertNotIn(secret_a, err_msg)
            self.assertNotIn(secret_b, err_msg)

            # Identical values for same case-insensitive key -> deduplicated consistently
            identical = _make_valid_source_env()
            identical["path"] = identical["PATH"]
            isolated = build_isolated_cli_env(run_dir, source_env=identical)
            self.assertEqual(isolated["PATH"], identical["PATH"])
            self.assertNotIn("path", isolated)

    def test_run_temp_dir_validation_valid_missing_and_file(self) -> None:
        source = _make_valid_source_env()
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)

            # Valid existing directory
            isolated = build_isolated_cli_env(base, source_env=source)
            self.assertEqual(isolated["TEMP"], str(base.resolve()))
            self.assertEqual(isolated["TMP"], str(base.resolve()))

            # Nonexistent directory -> rejected AND must NOT be auto-created
            missing_dir = base / "does_not_exist"
            with self.assertRaises(ValueError):
                build_isolated_cli_env(missing_dir, source_env=source)
            self.assertFalse(missing_dir.exists())

            # Path pointing to an existing file -> rejected
            file_path = base / "not_a_dir.txt"
            file_path.write_text("hello", encoding="utf-8")
            with self.assertRaises(ValueError):
                build_isolated_cli_env(file_path, source_env=source)


if __name__ == "__main__":
    unittest.main()
