"""End-to-end CLI workflow on a copy of tests/fixtures/toy_project (DESIGN.md section 9)."""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import REPO, git_available, make_skill, make_tool, ok, run_cli
from core import sync

FIXTURE_PROSE = (REPO / "tests" / "fixtures" / "toy_project" / "AGENTS.md").read_text()


def block(project: Path) -> str:
    text = (project / "AGENTS.md").read_text()
    inner = sync.extract_block(text)
    assert inner is not None, text
    return inner


def prose_outside_block(project: Path) -> str:
    text = (project / "AGENTS.md").read_text()
    start = text.index(sync.START)
    end = text.index(sync.END) + len(sync.END)
    return text[:start] + text[end:]


def log_args(name=None, pid=None, verdict="falsified", i=0, **extra):
    args = ["log"]
    args += ["--id", pid] if pid else ["--name", name]
    args += ["--hypothesis", extra.get("hypothesis", f"Hypothesis {i}"),
             "--change", extra.get("change", f"Change {i}"),
             "--predicted", f"Predicted {i}", "--observed", extra.get("observed", f"Observed {i}"),
             "--verdict", verdict]
    return args + list(extra.get("more", []))


def test_full_workflow(toy_project: Path):
    p = toy_project

    # --- init -------------------------------------------------------------------------
    out = ok(run_cli(p, "init", "--meta-fields", "reference", "--summary-budget-chars", "2500")).stdout
    assert "Initialized sim-harness" in out and "sync: AGENTS.md (updated)" in out
    assert (p / ".sim" / "config.json").is_file() and (p / ".sim" / "ledger.json").is_file()
    cfg = json.loads((p / ".sim" / "config.json").read_text())
    assert cfg["meta_fields"] == ["reference"] and cfg["summary_budget_chars"] == 2500
    assert (p / "AGENTS.md").read_text().startswith(FIXTURE_PROSE)
    assert "(none yet" in block(p)

    # --- log falsified attempts + rule-out ---------------------------------------------
    ok(run_cli(p, *log_args("Reflection pass output inverted and dark on case_04", i=1,
                            hypothesis="Vulkan viewport Y-flip missing in reflection pass",
                            more=["--reverted", "--files", "src/app.py", "--evidence", "captures/p1_a1_diff.png",
                                  "--tags", "vulkan", "reflections", "--meta", "reference=refs/case_04.png",
                                  "--harness", "dsh", "--model", "deepseek-v4.1-flash-1017"])))
    r = ok(run_cli(p, *log_args("reflection pass output INVERTED and dark on case_04!", i=2)))
    assert "Updated P1" in r.stdout  # normalized-name dedup
    r = ok(run_cli(p, "rule-out", "P1", "Projection Y-flip in reflection_pass.cpp (inverted geometry; brightness unchanged)"))
    assert "synced AGENTS.md (updated)" in r.stdout

    b = block(p)
    assert "- **P1** [active | vulkan, reflections | reference=refs/case_04.png | 2 falsified]: " \
           "Reflection pass output inverted and dark on case_04" in b
    assert "  - ✗ ruled out: Projection Y-flip in reflection_pass.cpp (inverted geometry; brightness unchanged)" in b
    assert "`captures/p1_a1_diff.png`" in b
    assert prose_outside_block(p).rstrip("\n") == FIXTURE_PROSE.rstrip("\n")
    assert (p / "AGENTS.md").read_text().startswith(FIXTURE_PROSE)

    show = ok(run_cli(p, "show", "p1")).stdout
    assert "#1 falsified (reverted)" in show and "harness=dsh model=deepseek-v4.1-flash-1017" in show
    assert "evidence: captures/p1_a1_diff.png" in show

    # --- overflow compression keeps a 1-line index for every active problem ------------
    for i in range(2, 26):
        ok(run_cli(p, *log_args(f"Distinct active problem {i}", i=i,
                                hypothesis=f"Hypothesis {i} " + "with plenty of supporting detail " * 4)))
    b = block(p)
    assert len(b) > 0
    ids = re.findall(r"^- \*\*(P\d+)\*\*", b, flags=re.M)
    assert sorted(ids, key=lambda s: int(s[1:])) == [f"P{i}" for i in range(1, 26)]
    assert "### Other Tracked Problems (index — run `sim show <P#>` before editing)" in b
    expanded, index = b.split("### Other Tracked Problems")
    assert "**P25**" in expanded  # most recent expanded
    assert "- **P1** [active | vulkan, reflections | reference=refs/case_04.png | 2 falsified]: " \
           "Reflection pass output inverted and dark on case_04 -> `sim show P1`" in index
    summary = ok(run_cli(p, "summary", "--focus", "P1")).stdout
    assert "✗ ruled out: Projection Y-flip" in summary.split("### Other Tracked Problems")[0]
    assert prose_outside_block(p).rstrip("\n") == FIXTURE_PROSE.rstrip("\n")

    # --- undocumented tool -> check-tools fails -> add SKILL.md -> passes --------------
    make_tool(p, "capture-frame.py", "#!/usr/bin/env python3\nprint('capture')\n")
    r = run_cli(p, "check-tools")
    assert r.returncode == 1
    assert "Undocumented tool(s) in tools/: capture-frame." in r.stdout
    assert "UNDOCUMENTED" in block(p)

    make_skill(p, "capture-frame", "Capture frame & diff against reference")
    r = ok(run_cli(p, "check-tools"))
    assert "OK: all 1 tool(s)" in r.stdout
    assert ("- `tools/capture-frame.py` — Capture frame & diff against reference "
            "(`.agents/skills/capture-frame/SKILL.md`)") in block(p)
    assert "UNDOCUMENTED" not in block(p)

    # --- status resolved + archived removes it from AGENTS.md, find still finds it -----
    ok(run_cli(p, "status", "P1", "resolved"))
    assert "**P1** [resolved" in block(p)
    ok(run_cli(p, "status", "P1", "archived"))
    assert "**P1**" not in block(p) and "Reflection pass output" not in block(p)
    assert run_cli(p, "find", "reflection").returncode == 1
    found = ok(run_cli(p, "find", "reflection", "--include-archived")).stdout
    assert found.startswith("P1 [archived | vulkan, reflections")
    assert ok(run_cli(p, "show", "P1")).stdout.startswith("P1 [archived]")

    # prose survived the whole session and sync is idempotent
    assert prose_outside_block(p).rstrip("\n") == FIXTURE_PROSE.rstrip("\n")
    before = (p / "AGENTS.md").read_bytes()
    assert ok(run_cli(p, "sync")).stdout.strip() == "AGENTS.md: unchanged"
    assert (p / "AGENTS.md").read_bytes() == before


def test_merge_and_alias_via_cli(sim_project: Path):
    p = sim_project
    ok(run_cli(p, *log_args("Loader crash", i=1)))
    ok(run_cli(p, *log_args("Crash in loader on start", i=2)))
    r = ok(run_cli(p, "merge", "P2", "P1"))
    assert "Merged P2 into P1 (2 attempts); alias P2 -> P1" in r.stdout
    r = ok(run_cli(p, *log_args(pid="P2", verdict="fixed", i=3)))
    assert "Updated P1 (via alias P2): attempt 3 fixed -> status resolved" in r.stdout
    show = ok(run_cli(p, "show", "P2")).stdout
    assert show.startswith("(P2 is an alias of P1)") and "aliases: P2" in show
    data = json.loads((p / ".sim" / "ledger.json").read_text())
    assert data["aliases"] == {"P2": "P1"} and [x["id"] for x in data["problems"]] == ["P1"]
    assert run_cli(p, "merge", "P1", "P2").returncode == 2


def test_cli_errors_are_clean(sim_project: Path, tmp_path: Path):
    p = sim_project
    r = run_cli(p, *log_args(pid="P9"))
    assert r.returncode == 2 and "unknown problem P9" in r.stderr and "Traceback" not in r.stderr
    r = run_cli(p, "log", "--name", "x", "--hypothesis", "h", "--change", "c", "--predicted", "p",
                "--observed", "o", "--verdict", "untested")
    assert r.returncode == 2  # argparse choices
    r = run_cli(p, "log", "--name", "x", "--hypothesis", "h", "--change", "c", "--predicted", "p", "--verdict", "fixed")
    assert r.returncode == 2 and "--observed" in r.stderr
    r = run_cli(p, "rule-out", "P1", "nothing to rule out")
    assert r.returncode == 2 and "unknown problem P1" in r.stderr
    r = run_cli(None, "summary", cwd=tmp_path)
    assert r.returncode == 2 and "sim init" in r.stderr
    data = json.loads((p / ".sim" / "ledger.json").read_text())
    assert data["problems"] == []  # nothing unevaluated was recorded


def test_project_discovery_from_subdirectory(sim_project: Path):
    sub = sim_project / "src"
    ok(run_cli(None, *log_args("Found from subdir", i=1), cwd=sub))
    assert "Found from subdir" in block(sim_project)


def test_long_field_warning_on_stderr(sim_project: Path):
    r = ok(run_cli(sim_project, *log_args("Verbose", i=1, observed="o" * 300)))
    assert "warning: --observed is 300 chars" in r.stderr


def test_env_provenance_defaults(sim_project: Path):
    ok(run_cli(sim_project, *log_args("Env provenance", i=1), env={"SIM_HARNESS": "antigravity", "SIM_MODEL": "m-9"}))
    a = json.loads((sim_project / ".sim" / "ledger.json").read_text())["problems"][0]["attempts"][0]
    assert (a["harness"], a["model"]) == ("antigravity", "m-9")


def test_broken_sync_target_does_not_fail_a_saved_write(sim_project: Path):
    """The ledger write is persisted before auto-sync; a broken target must not make `log`
    exit non-zero (callers would retry and duplicate the attempt)."""
    p = sim_project
    ok(run_cli(p, "init", "--sync-target", "CLAUDE.md", "--sync-target", "AGENTS.md"))
    (p / "CLAUDE.md").write_text("<!-- SIM:START -->\nhalf\n")
    r = ok(run_cli(p, *log_args("Saved despite sync", i=1)))
    assert "Created P1" in r.stdout and "WAS saved" in r.stderr and "CLAUDE.md" in r.stderr
    assert "Saved despite sync" in block(p)  # AGENTS.md (listed after the broken one) still synced
    data = json.loads((p / ".sim" / "ledger.json").read_text())
    assert len(data["problems"][0]["attempts"]) == 1
    r = run_cli(p, "sync")
    assert r.returncode == 2 and "AGENTS.md: unchanged" in r.stdout and "CLAUDE.md" in r.stderr
    assert (p / "CLAUDE.md").read_text() == "<!-- SIM:START -->\nhalf\n"


def test_auto_sync_disabled(sim_project: Path):
    ok(run_cli(sim_project, "init", "--no-auto-sync"))
    ok(run_cli(sim_project, *log_args("Not yet synced", i=1)))
    assert "Not yet synced" not in block(sim_project)
    ok(run_cli(sim_project, "sync"))
    assert "Not yet synced" in block(sim_project)


def test_reinit_keeps_ledger_and_force_resets_config(sim_project: Path):
    p = sim_project
    ok(run_cli(p, *log_args("Keep me", i=1)))
    ok(run_cli(p, "init", "--tool-gate-mode", "warn"))
    ok(run_cli(p, "init", "--summary-budget-chars", "9000"))
    cfg = json.loads((p / ".sim" / "config.json").read_text())
    assert cfg["tool_gate_mode"] == "warn" and cfg["summary_budget_chars"] == 9000
    out = ok(run_cli(p, "init", "--force")).stdout
    assert "kept existing" in out
    cfg = json.loads((p / ".sim" / "config.json").read_text())
    assert cfg["tool_gate_mode"] == "enforce" and cfg["summary_budget_chars"] == 3500
    assert "Keep me" in (p / ".sim" / "ledger.json").read_text()


def test_warn_mode_check_tools_exit_codes(sim_project: Path):
    ok(run_cli(sim_project, "init", "--tool-gate-mode", "warn"))
    make_tool(sim_project, "x.sh")
    r = run_cli(sim_project, "check-tools")
    assert r.returncode == 0 and "Undocumented" in r.stdout
    assert run_cli(sim_project, "check-tools", "--strict").returncode == 1
    data = json.loads(run_cli(sim_project, "check-tools", "--json", "--strict").stdout)
    assert data["ok"] is False and data["tools"][0]["name"] == "x"


@pytest.mark.skipif(not git_available(), reason="git not installed")
def test_local_vcs_mode_and_extra_targets(toy_project: Path):
    p = toy_project
    ok(run_cli(p, "init", "--vcs-mode", "local", "--sync-target", "AGENTS.md",
               "--sync-target", ".agents/rules/sim-harness.md:standalone", "--sync-target", "CLAUDE.md:fenced"))
    ok(run_cli(p, "init", "--vcs-mode", "local"))  # idempotent
    exclude = (p / ".git" / "info" / "exclude").read_text().splitlines()
    assert exclude.count(".sim/") == 1
    assert not (p / ".gitignore").exists()
    ok(run_cli(p, *log_args("Everywhere", i=1)))
    for rel in ("AGENTS.md", ".agents/rules/sim-harness.md", "CLAUDE.md"):
        assert "Everywhere" in (p / rel).read_text(), rel
    status = subprocess.run(["git", "status", "--porcelain"], cwd=p, capture_output=True, text=True).stdout
    assert ".sim" not in status
    ok(run_cli(p, "init", "--vcs-mode", "tracked"))
    assert ".sim/" not in (p / ".git" / "info" / "exclude").read_text().splitlines()


def test_concurrent_writers_do_not_lose_updates(sim_project: Path):
    procs = [
        subprocess.Popen([sys.executable, str(REPO / "core" / "sim_cli.py"), "-C", str(sim_project),
                          *log_args(f"Parallel problem {i}", i=i)],
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        for i in range(8)
    ]
    for proc in procs:
        assert proc.wait(timeout=60) == 0, proc.stderr.read()
    data = json.loads((sim_project / ".sim" / "ledger.json").read_text())
    assert len(data["problems"]) == 8
    assert sorted(x["id"] for x in data["problems"]) == sorted(f"P{i}" for i in range(1, 9))


def test_bin_sim_shim(sim_project: Path):
    r = subprocess.run([sys.executable, str(REPO / "bin" / "sim"), "-C", str(sim_project), "summary"],
                       capture_output=True, text=True)
    assert r.returncode == 0 and r.stdout.startswith("## SIM Memory")
    r = subprocess.run([sys.executable, "-m", "core.sim_cli", "--version"], cwd=REPO, capture_output=True, text=True)
    assert r.returncode == 0 and "sim-harness 0.1.0" in r.stdout


def test_pushed_block_is_capped_while_sim_summary_pulls_everything(sim_project: Path):
    """Harnesses truncate big instruction files (Antigravity: AGENTS.md > 24 KB or AGENTS.md +
    rules > ~20k tokens become path pointers), so the synced block is hard-capped and tells
    agents to pull `sim summary`, which stays complete."""
    p = sim_project
    ok(run_cli(p, "init", "--push-max-chars", "1500"))
    assert json.loads((p / ".sim" / "config.json").read_text())["push_max_chars"] == 1500
    for i in range(1, 21):
        ok(run_cli(p, *log_args(f"Capped problem {i}", i=i, hypothesis=f"Hypothesis {i} " + "detail " * 20)))
    b = block(p)
    assert len(b) < 1500
    assert "**Run `sim summary` first**" in b
    assert "not pushed here to keep this file small — run `sim summary`" in b
    summary = ok(run_cli(p, "summary")).stdout
    ids = re.findall(r"^- \*\*(P\d+)\*\*", summary, flags=re.M)
    assert sorted(ids, key=lambda s: int(s[1:])) == [f"P{i}" for i in range(1, 21)]
    assert "Run `sim summary` first" not in summary and "not pushed here" not in summary
    assert prose_outside_block(p).rstrip("\n") == FIXTURE_PROSE.rstrip("\n")

    ok(run_cli(p, "init", "--push-max-chars", "0"))  # pull pointer only
    b = block(p)
    assert "**Run `sim summary` first**" in b and "- **P" not in b and "(+20 more problem(s), 20 active" in b
    assert run_cli(p, "init", "--push-max-chars", "-5").returncode == 2


def test_oversized_agents_md_warns_on_sync_and_write(sim_project: Path):
    p = sim_project
    agents = p / "AGENTS.md"
    assert "warning" not in run_cli(p, "sync").stderr
    agents.write_text(agents.read_text() + "\n## Huge appendix\n\n" + "lorem ipsum " * 2600)
    r = ok(run_cli(p, "sync"))
    assert "warning: AGENTS.md is " in r.stderr and "> 24 KB" in r.stderr and "push_max_chars" in r.stderr
    r = ok(run_cli(p, *log_args("Still recorded", i=1)))
    assert "Created P1" in r.stdout and "warning: AGENTS.md is " in r.stderr
    assert "Still recorded" in block(p)
    r = ok(run_cli(p, "status", "P1", "active"))  # nothing re-synced -> no repeated nag
    assert "warning" not in r.stderr
