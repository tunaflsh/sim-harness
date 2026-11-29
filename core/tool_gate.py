"""Deterministic check: every script in ``tools_dir`` has ``skills_dir/<name>/SKILL.md``.

A *tool* is a top-level entry of ``tools_dir`` that is

* a regular file that is executable, has a known script extension, or starts
  with a ``#!`` shebang; or
* a directory containing ``__main__.py`` or an executable file (a packaged tool).

Ignored: dotfiles/dot-dirs, ``__pycache__``, ``__init__.py``, ``README*``, ``*.md``,
editor/byte-code leftovers, and anything matching ``config.tools_ignore`` globs.

The tool *name* is the entry name without its final extension
(``tools/capture-frame.py`` -> ``capture-frame``) and must be documented by
``<skills_dir>/<name>/SKILL.md`` whose YAML frontmatter has non-empty ``name``
(equal to ``<name>``, per the open SKILL.md standard) and ``description``.
"""

from __future__ import annotations

import fnmatch
import os
import stat
from dataclasses import dataclass, field
from typing import Any

from . import config as _config

SCRIPT_EXTENSIONS = frozenset(
    {
        ".py", ".sh", ".bash", ".zsh", ".fish", ".js", ".mjs", ".cjs", ".ts", ".rb",
        ".pl", ".ps1", ".lua", ".php", ".r", ".jl", ".tcl", ".awk", ".bat", ".cmd",
    }
)
IGNORED_NAMES = frozenset({"__pycache__", "__init__.py", "node_modules", "LICENSE", "Makefile"})
IGNORED_SUFFIXES = (".md", ".pyc", ".pyo", ".swp", ".swo", ".bak", ".orig", ".tmp", "~")
SKILL_FILE = "SKILL.md"


@dataclass
class ToolStatus:
    name: str
    path: str  # relative to project root, posix separators
    skill_path: str  # relative to project root, posix separators
    ok: bool
    problem: str = ""  # "" | "missing SKILL.md" | "invalid SKILL.md: ..."
    description: str = ""


@dataclass
class ToolReport:
    enabled: bool
    tools_dir: str
    skills_dir: str
    tools: list[ToolStatus] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return all(t.ok for t in self.tools)

    @property
    def registered(self) -> list[ToolStatus]:
        return [t for t in self.tools if t.ok]

    @property
    def failing(self) -> list[ToolStatus]:
        return [t for t in self.tools if not t.ok]

    def failure_message(self) -> str:
        """One-paragraph reason used by the CLI and the Antigravity Stop hook."""
        bad = self.failing
        if not bad:
            return ""
        names = ", ".join(
            t.name if t.problem == "missing SKILL.md" else f"{t.name} ({t.problem})" for t in bad
        )
        return (
            f"Undocumented tool(s) in {self.tools_dir}/: {names}. "
            f"Add {self.skills_dir}/<name>/SKILL.md (with name + description frontmatter) before finishing."
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "enabled": self.enabled,
            "tools_dir": self.tools_dir,
            "skills_dir": self.skills_dir,
            "tools": [t.__dict__.copy() for t in self.tools],
        }


# --------------------------------------------------------------------------- frontmatter


def _unquote(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        inner = value[1:-1]
        return inner.replace("''", "'") if value[0] == "'" else inner.replace('\\"', '"')
    # strip trailing YAML comment on plain scalars
    if " #" in value:
        value = value.split(" #", 1)[0].rstrip()
    return value


def parse_frontmatter(text: str) -> dict[str, str] | None:
    """Parse the leading ``---`` YAML frontmatter block (flat ``key: value`` subset).

    Supports plain/quoted scalars and ``|`` / ``>`` block scalars. Returns ``None``
    if the text does not start with a terminated frontmatter block.
    """
    if text.startswith("\ufeff"):
        text = text[1:]
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return None
    try:
        end = next(i for i in range(1, len(lines)) if lines[i].strip() in ("---", "..."))
    except StopIteration:
        return None
    body = lines[1:end]
    out: dict[str, str] = {}
    i = 0
    while i < len(body):
        line = body[i]
        i += 1
        if not line.strip() or line.lstrip().startswith("#") or line[:1].isspace():
            continue
        if ":" not in line:
            continue
        key, _, rest = line.partition(":")
        key = key.strip()
        rest = rest.strip()
        if rest[:1] in ("|", ">"):
            folded = rest[0] == ">"
            block: list[str] = []
            while i < len(body) and (not body[i].strip() or body[i][:1].isspace()):
                block.append(body[i].strip())
                i += 1
            value = " ".join(b for b in block if b) if folded else "\n".join(block).strip()
        elif rest == "":
            # plain multi-line scalar continued on indented lines
            block = []
            while i < len(body) and body[i][:1].isspace() and body[i].strip():
                block.append(body[i].strip())
                i += 1
            value = " ".join(block)
        else:
            value = _unquote(rest)
        out[key] = value.strip()
    return out


def validate_skill(path: str, expected_name: str) -> tuple[bool, str, str]:
    """Return ``(ok, problem, description)`` for a SKILL.md file."""
    if not os.path.isfile(path):
        return False, "missing SKILL.md", ""
    try:
        with open(path, encoding="utf-8") as fh:
            text = fh.read()
    except (OSError, UnicodeDecodeError) as exc:
        return False, f"invalid SKILL.md: unreadable ({exc.__class__.__name__})", ""
    fm = parse_frontmatter(text)
    if fm is None:
        return False, "invalid SKILL.md: missing --- frontmatter", ""
    name = fm.get("name", "").strip()
    desc = fm.get("description", "").strip()
    missing = [k for k, v in (("name", name), ("description", desc)) if not v]
    if missing:
        return False, f"invalid SKILL.md: missing {' + '.join(missing)}", desc
    if name != expected_name:
        return False, f"invalid SKILL.md: name {name!r} != {expected_name!r}", desc
    return True, "", desc


# --------------------------------------------------------------------------- discovery


def _is_ignored(name: str, ignore_globs: list[str]) -> bool:
    if name.startswith(".") or name in IGNORED_NAMES:
        return True
    if name.upper().startswith("README") or name.endswith(IGNORED_SUFFIXES):
        return True
    return any(fnmatch.fnmatch(name, pat) for pat in ignore_globs)


def _is_executable(st: os.stat_result) -> bool:
    return bool(st.st_mode & (stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH))


def _has_shebang(path: str) -> bool:
    try:
        with open(path, "rb") as fh:
            return fh.read(2) == b"#!"
    except OSError:
        return False


def _is_tool_file(path: str, st: os.stat_result) -> bool:
    if _is_executable(st):
        return True
    if os.path.splitext(path)[1].lower() in SCRIPT_EXTENSIONS:
        return True
    return _has_shebang(path)


def _is_tool_dir(path: str) -> bool:
    try:
        entries = list(os.scandir(path))
    except OSError:
        return False
    for e in entries:
        if e.name.startswith("."):
            continue
        if e.name == "__main__.py" and e.is_file():
            return True
        try:
            if e.is_file() and _is_executable(e.stat()):
                return True
        except OSError:
            continue
    return False


def tool_name(entry: str) -> str:
    stem, ext = os.path.splitext(entry)
    return stem if stem and ext else entry


def discover_tools(root: str, cfg: dict[str, Any]) -> list[tuple[str, str]]:
    """Return sorted ``(name, relpath)`` for every tool entry in ``tools_dir``."""
    tools_dir = cfg.get("tools_dir", "")
    if not tools_dir:
        return []
    abs_dir = os.path.join(root, tools_dir)
    if not os.path.isdir(abs_dir):
        return []
    ignore = list(cfg.get("tools_ignore") or [])
    found: list[tuple[str, str]] = []
    for entry in sorted(os.scandir(abs_dir), key=lambda e: e.name):
        if _is_ignored(entry.name, ignore):
            continue
        try:
            st = entry.stat()
        except OSError:  # dangling symlink etc.
            continue
        if stat.S_ISDIR(st.st_mode):
            if not _is_tool_dir(entry.path):
                continue
            name = entry.name
        elif stat.S_ISREG(st.st_mode):
            if not _is_tool_file(entry.path, st):
                continue
            name = tool_name(entry.name)
        else:
            continue
        found.append((name, f"{tools_dir}/{entry.name}"))
    return found


def check_tools(root: str, cfg: dict[str, Any] | None = None) -> ToolReport:
    """Check every tool in ``tools_dir`` for a valid matching ``SKILL.md``."""
    if cfg is None:
        cfg = _config.load_config(root)
    tools_dir = cfg.get("tools_dir", "")
    skills_dir = cfg.get("skills_dir", ".agents/skills")
    report = ToolReport(enabled=bool(tools_dir), tools_dir=tools_dir, skills_dir=skills_dir)
    for name, rel in discover_tools(root, cfg):
        skill_rel = f"{skills_dir}/{name}/{SKILL_FILE}"
        ok, problem, desc = validate_skill(os.path.join(root, skill_rel), name)
        report.tools.append(ToolStatus(name, rel, skill_rel, ok, problem, desc))
    return report


def format_report(report: ToolReport) -> str:
    if not report.enabled:
        return "Tool gate disabled (tools_dir is empty)."
    if not report.tools:
        return f"OK: no tools found in {report.tools_dir}/."
    lines = []
    for t in report.tools:
        mark = "ok  " if t.ok else "FAIL"
        detail = t.skill_path if t.ok else f"{t.problem} -> expected {t.skill_path}"
        lines.append(f"[{mark}] {t.path}: {detail}")
    if report.ok:
        lines.append(f"OK: all {len(report.tools)} tool(s) in {report.tools_dir}/ have a valid SKILL.md.")
    else:
        lines.append(report.failure_message())
    return "\n".join(lines)
