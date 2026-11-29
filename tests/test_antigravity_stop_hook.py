"""Tests for adapters/antigravity/hooks/stop.py (camelCase JSON over stdin/stdout)."""

from __future__ import annotations

import importlib.util
import io
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from conftest import HOOK, make_skill, make_tool, ok, run_cli


def load_hook():
    spec = importlib.util.spec_from_file_location("sim_stop_hook", HOOK)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


hook = load_hook()


def run_hook(payload, hook_path: Path = HOOK, raw: str | None = None):
    data = raw if raw is not None else json.dumps(payload)
    proc = subprocess.run([sys.executable, "-S", str(hook_path)], input=data, capture_output=True,
                          text=True, timeout=30)
    assert proc.returncode == 0, proc.stderr
    return json.loads(proc.stdout)


def payload(cwd, **kw):
    base = {"cwd": str(cwd), "conversationId": "c-1", "executionNum": 1, "terminationReason": "NO_TOOL_CALL",
            "continuationActive": False, "fullyIdle": True}
    base.update(kw)
    return base


@pytest.fixture
def enforced(sim_project: Path) -> Path:
    make_tool(sim_project, "capture-frame.sh")
    return sim_project


# --------------------------------------------------------------------------- no-op path


def test_noop_outside_initialized_repo(tmp_path):
    assert run_hook(payload(tmp_path)) == {}


def _best_ms(args, data="", runs=9):
    timings = []
    for _ in range(runs):
        t0 = time.perf_counter()
        proc = subprocess.run(args, input=data, capture_output=True, text=True)
        timings.append((time.perf_counter() - t0) * 1000)
        assert proc.returncode == 0, proc.stderr
    return min(timings), proc


def test_noop_is_under_20ms(tmp_path):
    """Whole-process wall time (interpreter start-up included) for the no-op path."""
    bare, _ = _best_ms([sys.executable, "-S", "-c", "pass"])
    if bare >= 15.0:
        pytest.skip(f"this interpreter alone needs {bare:.1f} ms to start; absolute 20 ms budget not measurable")
    data = json.dumps(payload(tmp_path, workspacePaths=[str(tmp_path)]))
    best, proc = _best_ms([sys.executable, "-S", str(HOOK)], data)
    assert proc.stdout.strip() == "{}"
    assert best < 20.0, f"no-op hook took {best:.1f} ms (bare interpreter {bare:.1f} ms)"


def test_noop_overhead_over_bare_interpreter_is_tiny(tmp_path):
    """Interpreter-independent check: the hook adds only a few ms over `python -S -c pass`."""
    data = json.dumps(payload(tmp_path))
    bare, _ = _best_ms([sys.executable, "-S", "-c", "pass"])
    best, proc = _best_ms([sys.executable, "-S", str(HOOK)], data)
    assert proc.stdout.strip() == "{}"
    assert best - bare < 5.0, f"hook {best:.1f} ms vs bare interpreter {bare:.1f} ms"


def test_noop_imports_only_builtins(tmp_path):
    """The no-op path must not import os/json/re (they dominate start-up cost under -S)."""
    proc = subprocess.run([sys.executable, "-S", "-X", "importtime", str(HOOK)],
                          input=json.dumps(payload(tmp_path)), capture_output=True, text=True)
    assert proc.returncode == 0 and proc.stdout.strip() == "{}"
    imported = {line.rsplit("|", 1)[-1].strip() for line in proc.stderr.splitlines() if "|" in line}
    assert not imported & {"os", "json", "re", "core", "fnmatch"}, sorted(imported)


def test_noop_in_process_is_fast(tmp_path):
    out = io.StringIO()
    t0 = time.perf_counter()
    hook.main(io.StringIO(json.dumps(payload(tmp_path))), out)
    assert (time.perf_counter() - t0) * 1000 < 20.0
    assert out.getvalue() == "{}\n"


@pytest.mark.parametrize("raw", ["", "not json", "[1, 2]", '{"cwd": 5}', '{"cwd": "/nonexistent/x"}', "null"])
def test_malformed_or_odd_input_is_noop(raw):
    proc = subprocess.run([sys.executable, "-S", str(HOOK)], input=raw, capture_output=True, text=True)
    assert proc.returncode == 0 and json.loads(proc.stdout) == {}


# --------------------------------------------------------------------------- enforcement


def test_blocks_undocumented_tools(enforced):
    out = run_hook(payload(enforced))
    assert out == {
        "decision": "continue",
        "reason": "Undocumented tool(s) in tools/: capture-frame. Add .agents/skills/<name>/SKILL.md "
                  "(with name + description frontmatter) before finishing.",
    }


def test_blocks_invalid_skill_and_passes_when_fixed(enforced):
    make_skill(enforced, "capture-frame", frontmatter="---\nname: capture-frame\n---\n")
    out = run_hook(payload(enforced))
    assert out["decision"] == "continue" and "capture-frame (invalid SKILL.md: missing description)" in out["reason"]
    make_skill(enforced, "capture-frame", "Capture frame")
    assert run_hook(payload(enforced)) == {}


def test_documented_or_empty_tools_pass(sim_project):
    assert run_hook(payload(sim_project)) == {}


def test_workspace_paths_fallback(enforced, tmp_path):
    out = run_hook({"workspacePaths": [str(tmp_path / "other"), str(enforced)],
                    "terminationReason": "NO_TOOL_CALL"})
    assert out["decision"] == "continue"


@pytest.mark.parametrize(
    "overrides",
    [
        {"continuationActive": True},
        {"terminationReason": "max_steps_exceeded"},
        {"terminationReason": "USER_CANCELLED"},
        {"terminationReason": None},
    ],
)
def test_safe_bypass(enforced, overrides):
    assert run_hook(payload(enforced, **overrides)) == {}


def test_missing_termination_reason_bypasses(enforced):
    p = payload(enforced)
    del p["terminationReason"]
    assert run_hook(p) == {}


@pytest.mark.parametrize("mode", ["warn", "off"])
def test_bypass_when_gate_not_enforced(enforced, mode):
    ok(run_cli(enforced, "init", "--tool-gate-mode", mode))
    assert run_hook(payload(enforced)) == {}


def test_corrupt_config_degrades_to_noop(enforced):
    (enforced / ".sim" / "config.json").write_text("{broken")
    proc = subprocess.run([sys.executable, "-S", str(HOOK)], input=json.dumps(payload(enforced)),
                          capture_output=True, text=True)
    assert proc.returncode == 0 and json.loads(proc.stdout) == {}
    assert "sim-harness stop hook" in proc.stderr


def test_works_through_symlinked_plugin_dir(enforced, tmp_path):
    """install.sh symlinks adapters/antigravity; the hook must still find core/."""
    link = tmp_path / "plugins" / "sim-harness"
    link.parent.mkdir()
    os.symlink(HOOK.parents[1], link)
    out = run_hook(payload(enforced), hook_path=link / "hooks" / "stop.py")
    assert out["decision"] == "continue"


# --------------------------------------------------------------------------- fast JSON parser


@pytest.mark.parametrize(
    "doc",
    [
        {"cwd": "/tmp/ünïcödé \"quoted\" \\ back\\slash", "n": -12, "f": 1.5e3, "t": True, "x": None,
         "arr": [1, [2, {"k": "v"}], [], {}], "esc": "\u2603\n\t\u0000"},
        {},
        [],
        "str",
        0,
    ],
)
def test_fast_loads_matches_json(doc):
    for text in (json.dumps(doc), json.dumps(doc, indent=2), json.dumps(doc, ensure_ascii=False)):
        assert hook._fast_loads(text) == json.loads(text)


@pytest.mark.parametrize("bad", ['{"a" 1}', '{"a": 1,}', "[1 2]", '{"a": 1} x', "{", '"unterminated', "-"])
def test_fast_loads_rejects_invalid(bad):
    with pytest.raises(ValueError):
        hook._fast_loads(bad)
