"""Unit tests for core/tool_gate.py: tools/ <-> .agents/skills/<name>/SKILL.md."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from conftest import make_skill, make_tool
from core import config as cfgmod
from core import ledger as led
from core import tool_gate


@pytest.fixture
def proj(tmp_path: Path) -> Path:
    cfgmod.write_config(str(tmp_path), cfgmod.default_config("demo"))
    return tmp_path


def check(proj: Path, **overrides):
    cfg = cfgmod.load_config(str(proj))
    cfg.update(overrides)
    return tool_gate.check_tools(str(proj), cfgmod.validate_config(cfg))


def test_no_tools_dir_is_ok(proj):
    report = check(proj)
    assert report.ok and report.tools == [] and report.enabled


def test_missing_skill_detected_then_fixed(proj):
    make_tool(proj, "capture-frame.sh")
    report = check(proj)
    assert not report.ok
    (t,) = report.tools
    assert (t.name, t.path, t.skill_path, t.problem) == (
        "capture-frame", "tools/capture-frame.sh", ".agents/skills/capture-frame/SKILL.md", "missing SKILL.md")
    msg = report.failure_message()
    assert msg == ("Undocumented tool(s) in tools/: capture-frame. Add .agents/skills/<name>/SKILL.md "
                   "(with name + description frontmatter) before finishing.")
    make_skill(proj, "capture-frame", "Capture frame & diff against reference")
    report = check(proj)
    assert report.ok and report.registered[0].description == "Capture frame & diff against reference"


def test_check_tools_loads_config_itself(proj):
    make_tool(proj, "x.py", "print(1)\n", executable=False)
    assert not tool_gate.check_tools(str(proj)).ok


@pytest.mark.parametrize(
    "frontmatter,problem",
    [
        ("# no frontmatter\n", "invalid SKILL.md: missing --- frontmatter"),
        ("---\nname: t\n", "invalid SKILL.md: missing --- frontmatter"),  # unterminated
        ("---\nname: t\n---\n", "invalid SKILL.md: missing description"),
        ("---\ndescription: does t\n---\n", "invalid SKILL.md: missing name"),
        ("---\nname: ''\ndescription:\n---\n", "invalid SKILL.md: missing name + description"),
        ("---\nname: other\ndescription: d\n---\n", "invalid SKILL.md: name 'other' != 't'"),
    ],
)
def test_invalid_frontmatter(proj, frontmatter, problem):
    make_tool(proj, "t.py", "print(1)\n")
    make_skill(proj, "t", frontmatter=frontmatter)
    (t,) = check(proj).tools
    assert not t.ok and t.problem == problem


@pytest.mark.parametrize(
    "frontmatter,desc",
    [
        ('---\nname: "t"\ndescription: "Quoted: with colon"\n---\n', "Quoted: with colon"),
        ("---\nname: 't'\ndescription: 'it''s fine'\n---\n", "it's fine"),
        ("---\nname: t\ndescription: >\n  Folded line one\n  line two\n---\n", "Folded line one line two"),
        ("---\nname: t\ndescription: |\n  Literal\n  block\n---\n", "Literal\nblock"),
        ("\ufeff---\nname: t # comment\ndescription: plain\nmetadata:\n  k: v\n---\n", "plain"),
    ],
)
def test_valid_frontmatter_variants(proj, frontmatter, desc):
    make_tool(proj, "t.py", "print(1)\n")
    make_skill(proj, "t", frontmatter=frontmatter)
    (t,) = check(proj).tools
    assert t.ok, t.problem
    assert t.description == desc


def test_ignores_non_tool_files(proj):
    tools = proj / "tools"
    make_tool(proj, "README.md", "# docs\n", executable=True)  # even if executable
    make_tool(proj, "readme", "docs\n", executable=True)
    make_tool(proj, "notes.md", "x\n", executable=False)
    make_tool(proj, ".hidden.sh", "#!/bin/sh\n", executable=True)
    make_tool(proj, "__init__.py", "", executable=False)
    make_tool(proj, "data.csv", "a,b\n", executable=False)
    make_tool(proj, "helper.pyc", "x", executable=False)
    make_tool(proj, "backup.sh~", "x", executable=True)
    (tools / "__pycache__").mkdir()
    (tools / "__pycache__" / "mod.cpython-314.pyc").write_bytes(b"x")
    (tools / ".git").mkdir()
    (tools / "assets").mkdir()  # no entrypoint -> not a tool
    (tools / "assets" / "img.png").write_bytes(b"x")
    report = check(proj)
    assert report.tools == [] and report.ok


def test_detects_tools_by_exec_bit_extension_shebang_and_package_dir(proj):
    make_tool(proj, "by-exec", "binary-ish\n", executable=True)
    make_tool(proj, "by-ext.py", "print(1)\n", executable=False)
    make_tool(proj, "by-shebang", "#!/usr/bin/env python3\n", executable=False)
    pkg = proj / "tools" / "pkgtool"
    pkg.mkdir()
    (pkg / "__main__.py").write_text("print(1)\n")
    exe_dir = proj / "tools" / "bundle"
    exe_dir.mkdir()
    (exe_dir / "run").write_text("#!/bin/sh\n")
    (exe_dir / "run").chmod(0o755)
    names = [t.name for t in check(proj).tools]
    assert names == ["bundle", "by-exec", "by-ext", "by-shebang", "pkgtool"]


def test_tools_ignore_globs_and_disabled_gate(proj):
    make_tool(proj, "common_lib.py", "x = 1\n", executable=False)
    make_tool(proj, "real.sh")
    assert [t.name for t in check(proj, tools_ignore=["common_*"]).tools] == ["real"]
    disabled = check(proj, tools_dir="")
    assert disabled.ok and not disabled.enabled and disabled.tools == []
    assert "disabled" in tool_gate.format_report(disabled)


def test_custom_dirs(proj):
    make_tool(proj, "x.sh", tools_dir="scripts")
    make_skill(proj, "x", skills_dir="docs/skills")
    report = check(proj, tools_dir="scripts", skills_dir="docs/skills")
    assert report.ok and report.tools[0].skill_path == "docs/skills/x/SKILL.md"


@pytest.mark.skipif(not hasattr(os, "symlink"), reason="symlinks unsupported")
def test_dangling_symlink_is_skipped(proj):
    (proj / "tools").mkdir()
    os.symlink(proj / "nowhere", proj / "tools" / "ghost.sh")
    assert check(proj).tools == []


def test_format_report_lists_each_tool(proj):
    make_tool(proj, "good.sh")
    make_skill(proj, "good")
    make_tool(proj, "bad.sh")
    text = tool_gate.format_report(check(proj))
    assert "[ok  ] tools/good.sh: .agents/skills/good/SKILL.md" in text
    assert "[FAIL] tools/bad.sh: missing SKILL.md -> expected .agents/skills/bad/SKILL.md" in text
    assert "Undocumented tool(s) in tools/: bad." in text


def test_registered_tools_render_in_summary(proj):
    make_tool(proj, "capture-frame.py", "print(1)\n")
    make_skill(proj, "capture-frame", "Capture frame & diff against reference")
    make_tool(proj, "undoc.sh")
    cfg = cfgmod.load_config(str(proj))
    out = led.render_summary(led.new_ledger(), cfg, tool_gate.check_tools(str(proj), cfg))
    assert "### Registered Tools (`tools/` -> `.agents/skills/`)" in out
    assert ("- `tools/capture-frame.py` — Capture frame & diff against reference "
            "(`.agents/skills/capture-frame/SKILL.md`)") in out
    assert "- `tools/undoc.sh` — ⚠ UNDOCUMENTED (missing SKILL.md): add `.agents/skills/undoc/SKILL.md`" in out


def test_summary_omits_tools_section_when_gate_disabled(proj):
    cfg = cfgmod.validate_config({**cfgmod.load_config(str(proj)), "tools_dir": ""})
    out = led.render_summary(led.new_ledger(), cfg, tool_gate.check_tools(str(proj), cfg))
    assert "Registered Tools" not in out and "SKILL.md" not in out
