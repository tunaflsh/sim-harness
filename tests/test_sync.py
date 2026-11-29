"""Unit tests for core/sync.py: fenced/standalone sync and VCS exclude handling."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from conftest import git_available
from core import config as cfgmod
from core import ledger as led
from core import sync
from core.config import SimError

PROSE_BEFORE = "# My Project\n\nHand-written rules.\n\n"
PROSE_AFTER = "\n## Footer\n\nMore prose after the block.\n"


def body(text="hello"):
    return f"## Title\n\n- {text}\n"


# --------------------------------------------------------------------------- apply_fenced (pure)


def test_apply_fenced_appends_to_existing_prose():
    out = sync.apply_fenced("# Notes\n\nkeep me\n", body())
    assert out == "# Notes\n\nkeep me\n\n<!-- SIM:START -->\n## Title\n\n- hello\n<!-- SIM:END -->\n"


def test_apply_fenced_on_empty_text():
    assert sync.apply_fenced("", body()) == "<!-- SIM:START -->\n## Title\n\n- hello\n<!-- SIM:END -->\n"


def test_apply_fenced_replaces_only_block_and_is_idempotent():
    original = PROSE_BEFORE + sync.render_block(body("old")) + "\n" + PROSE_AFTER
    once = sync.apply_fenced(original, body("new"))
    assert once.startswith(PROSE_BEFORE) and once.endswith("\n" + PROSE_AFTER)
    assert "- new" in once and "- old" not in once
    assert sync.apply_fenced(once, body("new")) == once
    assert sync.extract_block(once) == "## Title\n\n- new"


def test_apply_fenced_preserves_crlf():
    original = "# Win\r\n\r\n<!-- SIM:START -->\r\nold\r\n<!-- SIM:END -->\r\ntail\r\n"
    out = sync.apply_fenced(original, "a\nb")
    assert out == "# Win\r\n\r\n<!-- SIM:START -->\r\na\r\nb\r\n<!-- SIM:END -->\r\ntail\r\n"


def test_inline_marker_mentions_are_not_blocks():
    text = "Docs mention `<!-- SIM:START -->` inline and `<!-- SIM:END -->` too.\n"
    out = sync.apply_fenced(text, body())
    assert out.startswith(text) and out.count("<!-- SIM:START -->\n") == 1


def test_unterminated_block_raises():
    with pytest.raises(sync.SyncError):
        sync.apply_fenced("x\n<!-- SIM:START -->\nstuff\n", body())


def test_duplicate_blocks_collapse_to_one():
    blk = sync.render_block("old")
    text = f"top\n{blk}\nmiddle\n{blk}\nbottom\n"
    out = sync.apply_fenced(text, "new")
    assert out == "top\n<!-- SIM:START -->\nnew\n<!-- SIM:END -->\nmiddle\nbottom\n"


def test_markers_inside_code_fences_are_user_prose():
    example = "# Doc\n\nExample:\n\n```markdown\n<!-- SIM:START -->\nexample\n<!-- SIM:END -->\n```\n\n~~~\n<!-- SIM:START -->\n~~~\n"
    out = sync.apply_fenced(example, body())
    assert out.startswith(example)  # code examples untouched (even an unterminated START inside one)
    assert out == example + "\n" + sync.render_block(body()) + "\n"
    assert sync.apply_fenced(out, body()) == out
    assert sync.extract_block(out) == body().rstrip("\n")
    # a real block before/after code examples is still found and replaced in place
    real = "intro\n" + sync.render_block("old") + "\n\n```\n<!-- SIM:START -->\nx\n<!-- SIM:END -->\n```\n"
    assert sync.apply_fenced(real, "new") == real.replace("<!-- SIM:START -->\nold", "<!-- SIM:START -->\nnew")


def test_unclosed_code_fence_does_not_hide_the_block():
    text = "```\nstray fence\n" + sync.render_block("old") + "\n"
    once = sync.apply_fenced(text, "new")
    assert once == "```\nstray fence\n" + sync.render_block("new") + "\n"
    assert sync.apply_fenced(once, "new") == once


# --------------------------------------------------------------------------- targets on disk


@pytest.fixture
def proj(tmp_path: Path) -> Path:
    cfgmod.write_config(str(tmp_path), cfgmod.default_config("demo"))
    return tmp_path


def test_sync_creates_agents_md_cleanly_when_absent(proj):
    res = sync.sync_all(str(proj))
    assert res == [("AGENTS.md", "created")]
    text = (proj / "AGENTS.md").read_text()
    assert text.startswith("<!-- SIM:START -->\n" + led.BRIEFING_TITLE + "\n")
    assert text.endswith("<!-- SIM:END -->\n")
    assert sync.sync_all(str(proj)) == [("AGENTS.md", "unchanged")]


def test_sync_preserves_user_prose_byte_for_byte(proj):
    agents = proj / "AGENTS.md"
    agents.write_text(PROSE_BEFORE + sync.render_block("stale") + "\n" + PROSE_AFTER)
    assert sync.sync_all(str(proj)) == [("AGENTS.md", "updated")]
    first = agents.read_bytes()
    text = first.decode()
    assert text.startswith(PROSE_BEFORE) and text.endswith("<!-- SIM:END -->\n" + PROSE_AFTER)
    assert "stale" not in text
    mtime = agents.stat().st_mtime_ns
    assert sync.sync_all(str(proj)) == [("AGENTS.md", "unchanged")]
    assert agents.read_bytes() == first and agents.stat().st_mtime_ns == mtime


def test_sync_reflects_ledger_changes(proj):
    sync.sync_all(str(proj))
    ledger = led.load_ledger(str(proj))
    led.log_attempt(ledger, name="Flaky test", hypothesis="h", change="c", predicted="p", observed="o",
                    verdict="falsified")
    led.save_ledger(str(proj), ledger)
    assert sync.sync_all(str(proj)) == [("AGENTS.md", "updated")]
    assert "**P1** [active | 1 falsified]: Flaky test" in (proj / "AGENTS.md").read_text()


def test_standalone_rule_file_sync(proj):
    cfg = cfgmod.load_config(str(proj))
    cfg["sync_targets"] = [{"path": "AGENTS.md", "mode": "fenced"},
                           {"path": ".agents/rules/sim-harness.md", "mode": "standalone"},
                           {"path": "CLAUDE.md", "mode": "fenced"}]
    cfg = cfgmod.write_config(str(proj), cfg)
    res = dict(sync.sync_all(str(proj), cfg))
    assert res == {"AGENTS.md": "created", ".agents/rules/sim-harness.md": "created", "CLAUDE.md": "created"}
    rule = (proj / ".agents/rules/sim-harness.md").read_text()
    assert rule.startswith("---\ntrigger: always_on\n---\n" + sync.STANDALONE_NOTE + "\n<!-- SIM:START -->\n")
    assert rule.endswith("<!-- SIM:END -->\n")
    assert sync.extract_block(rule) == sync.extract_block((proj / "AGENTS.md").read_text())
    assert set(dict(sync.sync_all(str(proj), cfg)).values()) == {"unchanged"}


def test_standalone_refuses_to_clobber_unmanaged_file(proj):
    (proj / "RULES.md").write_text("my own rules\n")
    with pytest.raises(sync.SyncError, match="not managed"):
        sync.sync_target(str(proj), {"path": "RULES.md", "mode": "standalone"}, body())
    assert (proj / "RULES.md").read_text() == "my own rules\n"
    out = sync.render_standalone("RULES.md", body())
    assert not out.startswith("---")  # rule frontmatter only for .agents/rules/


def test_sync_target_path_must_stay_inside_project(proj):
    with pytest.raises(SimError):
        sync.sync_target(str(proj), {"path": "../escape.md", "mode": "fenced"}, body())
    with pytest.raises(SimError):
        cfgmod.validate_config({"sync_targets": [{"path": "/etc/passwd"}]})
    with pytest.raises(SimError):
        cfgmod.validate_config({"sync_targets": [{"path": "A.md", "mode": "weird"}]})


def test_unterminated_block_on_disk_is_left_untouched(proj):
    agents = proj / "AGENTS.md"
    agents.write_text("prose\n<!-- SIM:START -->\nhalf\n")
    with pytest.raises(sync.SyncError):
        sync.sync_all(str(proj))
    assert agents.read_text() == "prose\n<!-- SIM:START -->\nhalf\n"


def test_broken_target_does_not_block_other_targets(proj):
    cfg = cfgmod.load_config(str(proj))
    cfg["sync_targets"] = [{"path": "CLAUDE.md", "mode": "fenced"}, {"path": "AGENTS.md", "mode": "fenced"}]
    (proj / "CLAUDE.md").write_text("<!-- SIM:START -->\nhalf\n")
    with pytest.raises(sync.SyncError, match="CLAUDE.md") as info:
        sync.sync_all(str(proj), cfg)
    assert info.value.results[1] == ("AGENTS.md", "created")
    assert info.value.results[0][1].startswith("error:")
    assert sync.extract_block((proj / "AGENTS.md").read_text()) is not None
    assert (proj / "CLAUDE.md").read_text() == "<!-- SIM:START -->\nhalf\n"


def test_symlinked_target_is_written_through(proj):
    (proj / "AGENTS.md").write_text("# shared\n")
    (proj / "CLAUDE.md").symlink_to("AGENTS.md")
    cfg = cfgmod.load_config(str(proj))
    cfg["sync_targets"] = [{"path": "CLAUDE.md", "mode": "fenced"}, {"path": "AGENTS.md", "mode": "fenced"}]
    assert sync.sync_all(str(proj), cfg) == [("CLAUDE.md", "updated"), ("AGENTS.md", "unchanged")]
    assert (proj / "CLAUDE.md").is_symlink()
    assert (proj / "AGENTS.md").read_text().startswith("# shared\n\n<!-- SIM:START -->\n")


# --------------------------------------------------------------------------- truncation-safe push


def _log_many(proj, n):
    ledger = led.load_ledger(str(proj))
    for i in range(n):
        led.log_attempt(ledger, name=f"Problem {i} " + "with a fairly long descriptive name " * 2,
                        hypothesis="h " * 50, change="c", predicted="p", observed="o", verdict="falsified")
    led.save_ledger(str(proj), ledger)


def test_synced_block_is_capped_and_points_to_sim_summary(proj):
    cfg = cfgmod.load_config(str(proj))
    cfg["push_max_chars"] = 1500
    cfg = cfgmod.write_config(str(proj), cfg)
    _log_many(proj, 30)
    sync.sync_all(str(proj), cfg)
    blk = sync.extract_block((proj / "AGENTS.md").read_text())
    assert len(blk) < 1500
    assert led.PULL_RULE in blk and "more problem(s), 30 active" not in blk
    assert "not pushed here to keep this file small — run `sim summary`" in blk
    assert cfgmod.default_config()["push_max_chars"] == 6000


def test_push_max_chars_validation():
    assert cfgmod.validate_config({"push_max_chars": 0})["push_max_chars"] == 0
    for bad in (-1, True, "6000", 1.5):
        with pytest.raises(SimError, match="push_max_chars"):
            cfgmod.validate_config({"push_max_chars": bad})


def test_context_warnings_for_truncation_limits(proj):
    cfg = cfgmod.load_config(str(proj))
    assert sync.context_warnings(str(proj), cfg) == []  # missing files are fine
    sync.sync_all(str(proj), cfg)
    assert sync.context_warnings(str(proj), cfg) == []
    agents = proj / "AGENTS.md"
    agents.write_text("# Big\n\n" + "x" * (sync.TRUNCATE_BYTES + 10) + "\n" + agents.read_text())
    msgs = sync.context_warnings(str(proj), cfg)
    assert len(msgs) == 1 and msgs[0].startswith("AGENTS.md is 2") and "KB (> 24 KB)" in msgs[0]
    assert sync.context_warnings(str(proj), cfg, paths=["CLAUDE.md"]) == []  # per-file check scoped
    rules = proj / ".agents" / "rules"
    rules.mkdir(parents=True)
    (rules / "a.md").write_text("y" * (sync.CONTEXT_TOKEN_LIMIT * sync.CHARS_PER_TOKEN))
    (rules / "notes.txt").write_text("z" * 10**6)  # not a rule file: ignored
    msgs = sync.context_warnings(str(proj), cfg, paths=[])
    assert len(msgs) == 1 and "AGENTS.md + .agents/rules/*.md total ~" in msgs[0]


# --------------------------------------------------------------------------- VCS


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    if not git_available():
        pytest.skip("git not installed")
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    return tmp_path


def _exclude(repo: Path) -> str:
    return (repo / ".git" / "info" / "exclude").read_text()


def test_local_mode_exclude_is_idempotent_and_never_touches_gitignore(repo):
    (repo / ".gitignore").write_text("build/\n")
    msgs = sync.configure_vcs(str(repo), "local")
    assert any("added .sim/" in m for m in msgs)
    assert sync.configure_vcs(str(repo), "local") == []
    assert sync.configure_vcs(str(repo), "local") == []
    lines = _exclude(repo).splitlines()
    assert lines.count(".sim/") == 1 and lines.count(sync.EXCLUDE_COMMENT) == 1
    assert (repo / ".gitignore").read_text() == "build/\n"
    # git really ignores it
    (repo / ".sim").mkdir()
    (repo / ".sim" / "ledger.json").write_text("{}")
    status = subprocess.run(["git", "status", "--porcelain"], cwd=repo, capture_output=True, text=True).stdout
    assert ".sim" not in status


def test_tracked_mode_removes_only_our_entry(repo):
    info = repo / ".git" / "info"
    info.mkdir(parents=True, exist_ok=True)
    (info / "exclude").write_text("# user\n*.log\n")
    sync.configure_vcs(str(repo), "local")
    msgs = sync.configure_vcs(str(repo), "tracked")
    assert any("removed" in m for m in msgs)
    assert _exclude(repo) == "# user\n*.log\n"
    assert sync.configure_vcs(str(repo), "tracked") == []


def test_local_mode_respects_existing_user_entry(repo):
    info = repo / ".git" / "info"
    info.mkdir(parents=True, exist_ok=True)
    (info / "exclude").write_text("/.sim/\n")
    assert sync.configure_vcs(str(repo), "local") == []
    assert _exclude(repo) == "/.sim/\n"


def test_local_mode_in_subdirectory_project(repo):
    sub = repo / "packages" / "app"
    sub.mkdir(parents=True)
    sync.configure_vcs(str(sub), "local")
    assert ".sim/" in _exclude(repo).splitlines()


def test_local_mode_outside_git_warns(tmp_path, monkeypatch):
    monkeypatch.setenv("GIT_CEILING_DIRECTORIES", str(tmp_path.parent))
    msgs = sync.configure_vcs(str(tmp_path), "local")
    assert msgs and "not inside a git repository" in msgs[0]
    with pytest.raises(SimError):
        sync.configure_vcs(str(tmp_path), "sometimes")


def test_exclude_path_fallback_without_git_binary(tmp_path, monkeypatch):
    monkeypatch.setattr(sync.shutil, "which", lambda name: None)
    (tmp_path / ".git").mkdir()
    sub = tmp_path / "a" / "b"
    sub.mkdir(parents=True)
    assert sync.git_exclude_path(str(sub)) == str(tmp_path / ".git" / "info" / "exclude")
    wt = tmp_path / "wt"
    wt.mkdir()
    (wt / ".git").write_text("gitdir: ../.git/worktrees/wt\n")
    assert sync.git_exclude_path(str(wt)) == str(wt / "../.git/worktrees/wt" / "info" / "exclude")
    sync.configure_vcs(str(sub), "local")
    assert (tmp_path / ".git" / "info" / "exclude").read_text().splitlines()[-1] == ".sim/"
