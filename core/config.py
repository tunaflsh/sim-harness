"""Load, validate and write ``<project>/.sim/config.json``.

Stdlib only. Everything that touches the ``.sim/`` directory layout lives here so
the other modules agree on paths, defaults and atomic writes.
"""

from __future__ import annotations

import contextlib
import copy
import json
import os
import tempfile
from typing import Any, Iterator

SIM_DIR = ".sim"
CONFIG_FILE = "config.json"
LEDGER_FILE = "ledger.json"
CONFIG_VERSION = 1

TOOL_GATE_MODES = ("enforce", "warn", "off")
VCS_MODES = ("tracked", "local")
SYNC_MODES = ("fenced", "standalone")

DEFAULT_SYNC_TARGETS = [{"path": "AGENTS.md", "mode": "fenced"}]

DEFAULT_CONFIG: dict[str, Any] = {
    "version": CONFIG_VERSION,
    "project": "",
    "meta_fields": [],
    "tools_dir": "tools",
    "skills_dir": ".agents/skills",
    "tool_gate_mode": "enforce",
    "tools_ignore": [],
    "summary_budget_chars": 3500,
    # Hard cap on each *synced* block. Harnesses truncate large instruction files
    # (Antigravity: AGENTS.md > 24 KB, or AGENTS.md + rules > ~20k tokens, become file
    # pointers), so the pushed copy stays small and agents pull `sim summary` instead.
    "push_max_chars": 6000,
    "auto_sync_on_write": True,
    "vcs_mode": "tracked",
    "sync_targets": DEFAULT_SYNC_TARGETS,
}


class SimError(Exception):
    """User-facing error (bad input, missing project, corrupt files)."""


# --------------------------------------------------------------------------- paths


def sim_dir(root: str) -> str:
    return os.path.join(root, SIM_DIR)


def config_path(root: str) -> str:
    return os.path.join(root, SIM_DIR, CONFIG_FILE)


def ledger_path(root: str) -> str:
    return os.path.join(root, SIM_DIR, LEDGER_FILE)


def is_initialized(root: str) -> bool:
    return os.path.isfile(config_path(root))


def find_project_root(start: str | None = None) -> str | None:
    """Walk up from ``start`` (default: cwd) to the nearest dir with ``.sim/config.json``."""
    cur = os.path.abspath(start or os.getcwd())
    while True:
        if is_initialized(cur):
            return cur
        parent = os.path.dirname(cur)
        if parent == cur:
            return None
        cur = parent


def safe_relpath(root: str, rel: str, what: str = "path") -> str:
    """Resolve ``rel`` inside ``root``; reject absolute paths and ``..`` escapes."""
    if not isinstance(rel, str) or not rel.strip():
        raise SimError(f"{what} must be a non-empty relative path")
    if os.path.isabs(rel):
        raise SimError(f"{what} must be relative to the project root, got {rel!r}")
    root_abs = os.path.realpath(root)
    full = os.path.realpath(os.path.join(root_abs, rel))
    if full != root_abs and not full.startswith(root_abs + os.sep):
        raise SimError(f"{what} escapes the project root: {rel!r}")
    return os.path.join(root, os.path.normpath(rel))


# --------------------------------------------------------------------------- io


def atomic_write(path: str, text: str) -> None:
    """Write ``text`` to ``path`` atomically (temp file + rename), creating parents.

    Symlinks are written *through* (e.g. ``CLAUDE.md -> AGENTS.md`` stays a link and
    the target file is updated) instead of being replaced by a regular file."""
    path = os.path.realpath(path)
    parent = os.path.dirname(path)
    os.makedirs(parent, exist_ok=True)
    mode = None
    if os.path.exists(path):
        mode = os.stat(path).st_mode & 0o7777
    fd, tmp = tempfile.mkstemp(prefix=".sim-tmp-", dir=parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
            fh.write(text)
        if mode is not None:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def read_json(path: str) -> Any:
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except json.JSONDecodeError as exc:
        raise SimError(f"{path} is not valid JSON: {exc}") from exc


def write_json(path: str, data: Any) -> None:
    atomic_write(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


@contextlib.contextmanager
def project_lock(root: str) -> Iterator[None]:
    """Exclusive advisory lock around read-modify-write cycles of ``.sim/``.

    Prevents two agents/sessions from losing each other's ledger updates. The lock
    is taken on the ``.sim`` directory itself (no stray lock file to commit). Falls
    back to a no-op where ``fcntl``/directory locking is unavailable.
    """
    try:
        import fcntl  # noqa: PLC0415 - optional, POSIX only
    except ImportError:  # pragma: no cover - non-POSIX
        yield
        return
    os.makedirs(sim_dir(root), exist_ok=True)
    try:
        fd = os.open(sim_dir(root), os.O_RDONLY)
    except OSError:  # pragma: no cover - platform without directory fds
        yield
        return
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


# --------------------------------------------------------------------------- config


def default_config(project: str = "") -> dict[str, Any]:
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    cfg["project"] = project
    return cfg


def _norm_dir(value: Any, key: str) -> str:
    if not isinstance(value, str):
        raise SimError(f"config.{key} must be a string")
    value = value.strip().replace("\\", "/")
    if value == "":
        return ""
    if os.path.isabs(value) or ".." in value.split("/"):
        raise SimError(f"config.{key} must be a path relative to the project root")
    value = os.path.normpath(value).replace("\\", "/")
    if value == ".":
        raise SimError(f"config.{key} must be a subdirectory, not the project root itself")
    return value


def validate_config(cfg: dict[str, Any]) -> dict[str, Any]:
    """Fill defaults and validate types/enums. Returns a new normalized dict."""
    if not isinstance(cfg, dict):
        raise SimError("config.json must contain a JSON object")
    out = default_config()
    out.update(cfg)

    if not isinstance(out["project"], str):
        raise SimError("config.project must be a string")

    meta = out["meta_fields"]
    if isinstance(meta, str):
        meta = [m for m in (s.strip() for s in meta.split(",")) if m]
    if not isinstance(meta, list) or not all(isinstance(m, str) and m.strip() for m in meta):
        raise SimError("config.meta_fields must be a list of non-empty strings")
    out["meta_fields"] = list(dict.fromkeys(m.strip() for m in meta))

    out["tools_dir"] = _norm_dir(out["tools_dir"], "tools_dir")
    out["skills_dir"] = _norm_dir(out["skills_dir"], "skills_dir")
    if not out["skills_dir"]:
        raise SimError("config.skills_dir must not be empty")

    if out["tool_gate_mode"] not in TOOL_GATE_MODES:
        raise SimError(f"config.tool_gate_mode must be one of {', '.join(TOOL_GATE_MODES)}")

    ignore = out["tools_ignore"]
    if not isinstance(ignore, list) or not all(isinstance(p, str) for p in ignore):
        raise SimError("config.tools_ignore must be a list of glob strings")

    budget = out["summary_budget_chars"]
    if isinstance(budget, bool) or not isinstance(budget, int) or budget <= 0:
        raise SimError("config.summary_budget_chars must be a positive integer")

    cap = out["push_max_chars"]
    if isinstance(cap, bool) or not isinstance(cap, int) or cap < 0:
        raise SimError("config.push_max_chars must be a non-negative integer (0 = pull pointer only)")

    if not isinstance(out["auto_sync_on_write"], bool):
        raise SimError("config.auto_sync_on_write must be true or false")

    if out["vcs_mode"] not in VCS_MODES:
        raise SimError(f"config.vcs_mode must be one of {', '.join(VCS_MODES)}")

    targets = out["sync_targets"]
    if not isinstance(targets, list):
        raise SimError("config.sync_targets must be a list")
    norm_targets: list[dict[str, str]] = []
    seen: set[str] = set()
    for t in targets:
        if isinstance(t, str):
            t = {"path": t, "mode": "fenced"}
        if not isinstance(t, dict) or not isinstance(t.get("path"), str) or not t["path"].strip():
            raise SimError("each config.sync_targets entry needs a non-empty 'path'")
        mode = t.get("mode", "fenced")
        if mode not in SYNC_MODES:
            raise SimError(f"sync target {t['path']!r}: mode must be one of {', '.join(SYNC_MODES)}")
        path = t["path"].strip().replace("\\", "/")
        if os.path.isabs(path) or ".." in path.split("/"):
            raise SimError(f"sync target {path!r} must be a relative path inside the project")
        key = os.path.normpath(path)
        if key in seen:
            continue
        seen.add(key)
        norm_targets.append({"path": path, "mode": mode})
    out["sync_targets"] = norm_targets
    return out


def load_config(root: str) -> dict[str, Any]:
    path = config_path(root)
    if not os.path.isfile(path):
        raise SimError(f"{root} is not a sim-harness project (missing {SIM_DIR}/{CONFIG_FILE}); run `sim init`")
    cfg = validate_config(read_json(path))
    if not cfg["project"]:
        cfg["project"] = os.path.basename(os.path.abspath(root))
    return cfg


def write_config(root: str, cfg: dict[str, Any]) -> dict[str, Any]:
    cfg = validate_config(cfg)
    write_json(config_path(root), cfg)
    return cfg
