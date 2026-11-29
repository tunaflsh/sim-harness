"""Packaging checks (DESIGN.md section 9.1-9.2): manifest, hooks schema, skill mirror,
install.sh behaviour, and stdlib-only imports."""

from __future__ import annotations

import ast
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import HOOK, REPO, make_tool
from core import tool_gate

ADAPTER = REPO / "adapters" / "antigravity"
ALLOWED_MANIFEST_KEYS = {"name", "displayName", "description", "version", "suggestedPrompts"}


def test_plugin_manifest_contract():
    manifest = json.loads((ADAPTER / "plugin.json").read_text())
    assert set(manifest) <= ALLOWED_MANIFEST_KEYS
    assert manifest == {
        "name": "sim-harness",
        "displayName": "SIM Harness",
        "description": "Portable SIM ledger (evaluated hypotheses & fixes) and tool-to-skill enforcement "
                       "via AGENTS.md across harnesses.",
        "version": "0.1.0",
        "suggestedPrompts": [
            "/sim init — configure SIM ledger, AGENTS.md sync, and tool rules for this project",
            "/sim log — record a tested hypothesis or fix into the SIM ledger",
            "/sim check — verify all project tools have SKILL.md docs",
        ],
    }


def test_hooks_json_stop_schema():
    hooks = json.loads((ADAPTER / "hooks.json").read_text())
    assert list(hooks) == ["sim-harness"]
    group = hooks["sim-harness"]
    assert list(group) == ["Stop"]  # the only hook in v1
    stop = group["Stop"]
    assert isinstance(stop, list) and len(stop) == 1  # flat array, no matcher grouping
    (entry,) = stop
    assert entry["type"] == "command" and "matcher" not in entry and "hooks" not in entry
    assert isinstance(entry.get("timeout", 30), int) and 0 < entry.get("timeout", 30) <= 30  # seconds
    cmd = entry["command"]
    assert cmd.startswith("python3") and cmd.endswith("hooks/stop.py")
    # Antigravity runs plugin hooks via `sh -c` with cwd = the plugin dir and does NOT
    # substitute ${PLUGIN_ROOT} into `command`, so the script must be referenced relatively.
    assert "${" not in cmd and "$PLUGIN_ROOT" not in cmd
    rel = cmd.split()[-1]
    assert not os.path.isabs(rel)
    assert (ADAPTER / rel).resolve() == HOOK.resolve()


@pytest.mark.skipif(shutil.which("python3") is None or shutil.which("sh") is None, reason="needs python3 + sh")
def test_hooks_json_command_runs_like_antigravity(tmp_path, sim_project):
    """Execute the exact hooks.json command the way Antigravity does (sh -c, cwd = plugin dir,
    reached through the install.sh symlink): no-op outside SIM projects, blocks in one."""
    link = tmp_path / "plugins" / "sim-harness"
    link.parent.mkdir()
    os.symlink(ADAPTER, link)
    (entry,) = json.loads((link / "hooks.json").read_text())["sim-harness"]["Stop"]
    env = {**os.environ, "PLUGIN_ROOT": str(link)}

    def fire(cwd):
        payload = json.dumps({"cwd": str(cwd), "terminationReason": "NO_TOOL_CALL", "continuationActive": False})
        r = subprocess.run(["sh", "-c", entry["command"]], cwd=link, input=payload, capture_output=True,
                           text=True, env=env, timeout=30)
        assert r.returncode == 0, r.stderr
        return json.loads(r.stdout)

    assert fire(tmp_path) == {}
    make_tool(sim_project, "undocumented.sh")
    assert fire(sim_project)["decision"] == "continue"


def test_adapter_skill_mirrors_canonical_skill():
    canonical = (REPO / "skills" / "sim" / "SKILL.md").read_bytes()
    mirror = (ADAPTER / "skills" / "sim" / "SKILL.md").read_bytes()
    assert mirror == canonical, "adapters/antigravity/skills/sim/SKILL.md drifted; copy skills/sim/SKILL.md"
    ok, problem, desc = tool_gate.validate_skill(str(REPO / "skills" / "sim" / "SKILL.md"), "sim")
    assert ok, problem
    assert len(desc) <= 1024


def test_skill_tells_agents_to_pull_sim_summary():
    """The skill listing is the channel that survives AGENTS.md truncation (Antigravity swaps
    oversized AGENTS.md / rules for path pointers), so it must carry the pull instruction."""
    _, _, desc = tool_gate.validate_skill(str(REPO / "skills" / "sim" / "SKILL.md"), "sim")
    assert "run `sim summary` at the start of a task" in desc
    body = (REPO / "skills" / "sim" / "SKILL.md").read_text()
    assert "## Start of every task: `sim summary`" in body and "--push-max-chars" in body


@pytest.mark.parametrize("path", sorted([*(REPO / "core").glob("*.py"), HOOK, REPO / "bin" / "sim"]))
def test_stdlib_only_imports(path: Path):
    tree = ast.parse(path.read_text(), filename=str(path))
    mods = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            mods.update(a.name.split(".")[0] for a in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            mods.add(node.module.split(".")[0])
    third_party = {m for m in mods if m not in sys.stdlib_module_names and m != "core"}
    assert not third_party, f"{path.name} imports non-stdlib modules: {third_party}"


def test_hook_and_cli_are_executable():
    for p in (HOOK, REPO / "core" / "sim_cli.py", REPO / "bin" / "sim", REPO / "install.sh"):
        assert os.access(p, os.X_OK), p


# --------------------------------------------------------------------------- install.sh


def _install(tmp_path: Path, *args: str):
    env = {**os.environ, "HOME": str(tmp_path / "home"), "SIM_HARNESS_PLUGINS_DIR": str(tmp_path / "plugins")}
    return subprocess.run(["bash", str(REPO / "install.sh"), *args], capture_output=True, text=True, env=env)


def test_install_dry_run_changes_nothing(tmp_path):
    r = _install(tmp_path, "--dry-run")
    assert r.returncode == 0, r.stderr
    assert "[dry-run] ln -s" in r.stdout
    assert not (tmp_path / "plugins").exists()
    assert "skills/sim" in r.stdout and "DSH" in r.stdout  # generic harness instructions


def test_install_uninstall_cycle(tmp_path):
    dest = tmp_path / "plugins" / "sim-harness"
    r = _install(tmp_path)
    assert r.returncode == 0, r.stderr
    assert dest.is_symlink() and dest.resolve() == ADAPTER.resolve()
    assert (dest / "plugin.json").is_file() and (dest / "hooks" / "stop.py").is_file()
    r = _install(tmp_path)
    assert r.returncode == 0 and "already linked" in r.stdout
    r = _install(tmp_path, "--uninstall", "--dry-run")
    assert r.returncode == 0 and dest.is_symlink()
    r = _install(tmp_path, "--uninstall")
    assert r.returncode == 0 and not dest.exists() and not dest.is_symlink()
    r = _install(tmp_path, "--uninstall")
    assert r.returncode == 0 and "Nothing to uninstall" in r.stdout


def test_install_defaults_to_gemini_plugins_dir(tmp_path):
    env = {k: v for k, v in os.environ.items() if k != "SIM_HARNESS_PLUGINS_DIR"}
    env["HOME"] = str(tmp_path)
    r = subprocess.run(["bash", str(REPO / "install.sh"), "--dry-run"], capture_output=True, text=True, env=env)
    assert r.returncode == 0
    assert f"{tmp_path}/.gemini/config/plugins/sim-harness" in r.stdout


def test_install_refuses_to_clobber_foreign_path(tmp_path):
    dest = tmp_path / "plugins" / "sim-harness"
    dest.mkdir(parents=True)
    (dest / "keep.txt").write_text("mine")
    r = _install(tmp_path)
    assert r.returncode == 1 and "already exists" in r.stderr
    r = _install(tmp_path, "--uninstall")
    assert r.returncode == 1 and (dest / "keep.txt").read_text() == "mine"
    assert _install(tmp_path, "--bogus").returncode == 2
