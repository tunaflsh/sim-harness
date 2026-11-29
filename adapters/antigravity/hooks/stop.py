#!/usr/bin/env -S python3 -S
"""Antigravity ``Stop`` hook: block finishing while ``tools/`` has undocumented scripts.

Contract (DESIGN.md section 8):

* stdin: camelCase JSON (``cwd``, ``terminationReason``, ``continuationActive``, ...).
  ``workspacePaths`` is also consulted when ``cwd`` is absent.
* Strict no-op (``{}``, exit 0) when ``<cwd>/.sim/config.json`` does not exist. This
  path imports only builtin modules (no ``os``/``json``/``re``, which cost 2-16 ms
  under ``python3 -S``) so the hook adds ~1-2 ms over bare interpreter start-up.
* ``{}`` when ``continuationActive`` is true, ``terminationReason != "NO_TOOL_CALL"``
  or ``tool_gate_mode != "enforce"`` (loop & cancel safety).
* Otherwise runs ``core.tool_gate.check_tools(cwd)`` and emits
  ``{"decision": "continue", "reason": "..."}`` when tools lack a valid SKILL.md.
* Never fails the agent: any internal error degrades to ``{}`` with exit 0.
"""

import sys

try:  # builtin modules only on the no-op path: ``os`` alone costs 2-16 ms under -S
    from posix import stat as _stat
except ImportError:  # pragma: no cover - Windows
    from nt import stat as _stat

_WS = " \t\r\n"


def _isfile(path):
    try:
        return (_stat(path).st_mode & 0o170000) == 0o100000
    except (OSError, ValueError, TypeError):
        return False


def _config_path(root):
    return root.rstrip("/\\") + "/.sim/config.json"


class _ParseError(ValueError):
    pass


def _fast_loads(s):
    """Minimal JSON parser on top of the C ``_json.scanstring`` (no ``re`` import)."""
    try:
        from _json import scanstring
    except ImportError:  # pragma: no cover - non-CPython
        import json

        return json.loads(s)

    n = len(s)

    def ws(i):
        while i < n and s[i] in _WS:
            i += 1
        return i

    def value(i):
        i = ws(i)
        if i >= n:
            raise _ParseError("unexpected end")
        c = s[i]
        if c == '"':
            return scanstring(s, i + 1, True)
        if c == "{":
            obj = {}
            i = ws(i + 1)
            if i < n and s[i] == "}":
                return obj, i + 1
            while True:
                i = ws(i)
                if i >= n or s[i] != '"':
                    raise _ParseError("expected key")
                key, i = scanstring(s, i + 1, True)
                i = ws(i)
                if i >= n or s[i] != ":":
                    raise _ParseError("expected ':'")
                val, i = value(i + 1)
                obj[key] = val
                i = ws(i)
                if i < n and s[i] == ",":
                    i += 1
                    continue
                if i < n and s[i] == "}":
                    return obj, i + 1
                raise _ParseError("expected ',' or '}'")
        if c == "[":
            arr = []
            i = ws(i + 1)
            if i < n and s[i] == "]":
                return arr, i + 1
            while True:
                val, i = value(i)
                arr.append(val)
                i = ws(i)
                if i < n and s[i] == ",":
                    i += 1
                    continue
                if i < n and s[i] == "]":
                    return arr, i + 1
                raise _ParseError("expected ',' or ']'")
        for lit, val in (("true", True), ("false", False), ("null", None)):
            if s.startswith(lit, i):
                return val, i + len(lit)
        j = i
        while j < n and s[j] in "+-0123456789.eE":
            j += 1
        if j == i:
            raise _ParseError(f"unexpected character {c!r}")
        tok = s[i:j]
        try:
            return (float(tok) if any(ch in tok for ch in ".eE") else int(tok)), j
        except ValueError:
            raise _ParseError(f"bad number {tok!r}") from None

    val, end = value(0)
    if ws(end) != n:
        raise _ParseError("trailing data")
    return val


def _emit(stdout, obj):
    if not obj:
        stdout.write("{}\n")
    else:
        import json

        stdout.write(json.dumps(obj) + "\n")
    stdout.flush()


def _candidate_roots(payload):
    roots = []
    cwd = payload.get("cwd")
    if isinstance(cwd, str) and cwd:
        roots.append(cwd)
    ws = payload.get("workspacePaths")
    if isinstance(ws, list):
        roots.extend(p for p in ws if isinstance(p, str) and p)
    return roots


def _find_initialized(payload):
    for root in _candidate_roots(payload):
        if _isfile(_config_path(root)):
            return root
    return None


def decide(payload):
    """Pure decision function: returns the JSON object to print."""
    if not isinstance(payload, dict):
        return {}
    root = _find_initialized(payload)
    if root is None:
        return {}
    if payload.get("continuationActive") is True:
        return {}
    if payload.get("terminationReason") != "NO_TOOL_CALL":
        return {}

    import os

    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__)))))
    if repo not in sys.path:
        sys.path.insert(0, repo)
    from core import config as cfgmod
    from core import tool_gate

    cfg = cfgmod.load_config(root)
    if cfg.get("tool_gate_mode") != "enforce":
        return {}
    report = tool_gate.check_tools(root, cfg)
    if report.ok:
        return {}
    return {"decision": "continue", "reason": report.failure_message()}


def main(stdin=None, stdout=None):
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    try:
        buf = getattr(stdin, "buffer", None)
        raw = buf.read().decode("utf-8", "replace") if buf is not None else stdin.read()
        payload = _fast_loads(raw) if raw.strip() else {}
    except Exception:  # malformed input: never block the agent
        payload = {}
    try:
        result = decide(payload)
    except Exception as exc:  # degrade to no-op, but leave a trace for debugging
        sys.stderr.write(f"sim-harness stop hook: {exc.__class__.__name__}: {exc}\n")
        result = {}
    _emit(stdout, result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
