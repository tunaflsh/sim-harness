"""Shared helpers for the sim-harness test suite (pytest, stdlib only otherwise)."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
CLI = REPO / "core" / "sim_cli.py"
HOOK = REPO / "adapters" / "antigravity" / "hooks" / "stop.py"
FIXTURE = REPO / "tests" / "fixtures" / "toy_project"

if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))


def git_available() -> bool:
    return shutil.which("git") is not None


def run_cli(project: Path | str | None, *args: str, cwd: Path | str | None = None,
            env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
    cmd = [sys.executable, str(CLI)]
    if project is not None:
        cmd += ["-C", str(project)]
    cmd += list(args)
    full_env = {k: v for k, v in os.environ.items() if not k.startswith("SIM_")}
    full_env.update(env or {})
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env=full_env, timeout=60)


def ok(proc: subprocess.CompletedProcess) -> subprocess.CompletedProcess:
    assert proc.returncode == 0, f"exit {proc.returncode}\nstdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
    return proc


def make_tool(project: Path, name: str, body: str = "#!/bin/sh\necho ok\n", executable: bool = True,
              tools_dir: str = "tools") -> Path:
    d = project / tools_dir
    d.mkdir(parents=True, exist_ok=True)
    p = d / name
    p.write_text(body)
    if executable:
        p.chmod(0o755)
    return p


def make_skill(project: Path, name: str, description: str = "Does a useful thing.",
               skills_dir: str = ".agents/skills", frontmatter: str | None = None) -> Path:
    d = project / skills_dir / name
    d.mkdir(parents=True, exist_ok=True)
    p = d / "SKILL.md"
    if frontmatter is None:
        frontmatter = f"---\nname: {name}\ndescription: {description}\n---\n"
    p.write_text(frontmatter + f"\n# {name}\n\nUsage notes.\n")
    return p


@pytest.fixture
def toy_project(tmp_path: Path) -> Path:
    """Fresh copy of tests/fixtures/toy_project as a git repo (when git exists)."""
    dest = tmp_path / "toy_project"
    shutil.copytree(FIXTURE, dest)
    if git_available():
        subprocess.run(["git", "init", "-q", str(dest)], check=True, capture_output=True)
    return dest


@pytest.fixture
def sim_project(toy_project: Path) -> Path:
    ok(run_cli(toy_project, "init"))
    return toy_project
