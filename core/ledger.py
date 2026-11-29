"""Evaluated-only SIM ledger: CRUD, dedup/merge/aliases, ``ruled_out`` rollups,
search, and the adaptive agent-first briefing (Push-Index + Pull-Detail).

All mutating functions operate on an in-memory ledger ``dict`` (the JSON schema in
DESIGN.md section 5) and accept an optional ``now`` ISO timestamp for determinism.
Persistence is done with :func:`load_ledger` / :func:`save_ledger`.
"""

from __future__ import annotations

import datetime as _dt
import os
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Sequence

from . import config as _config
from .config import SimError

LEDGER_VERSION = 1
VERDICTS = ("falsified", "partial", "fixed", "regressed")
STATUSES = ("active", "resolved", "archived")
TEXT_FIELDS = ("hypothesis", "change", "predicted", "observed")
SOFT_LIMIT_CHARS = 280
BRIEFING_FIELD_LIMIT = 240  # per-field truncation inside the pushed briefing only
OVERFLOW_MAX_ATTEMPTS = 5  # attempts shown per expanded problem once over budget

VERDICT_MARK = {"falsified": "✗", "partial": "◐", "fixed": "✓", "regressed": "↺"}
_STATUS_RANK = {"active": 0, "resolved": 1, "archived": 2}
_ID_RE = re.compile(r"^\s*[Pp]?\s*(\d+)\s*$")

BRIEFING_TITLE = "## SIM Memory & Project Tools (managed by sim-harness — do not hand-edit)"
EXPANDED_HEADING = "### Evaluated Problems (DO NOT REPEAT falsified attempts; guard fixed ones from regression)"
INDEX_HEADING = "### Other Tracked Problems (index — run `sim show <P#>` before editing)"


# --------------------------------------------------------------------------- helpers


def now_iso() -> str:
    return _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def normalize_name(name: str) -> str:
    """Deterministic dedup key: casefold, drop punctuation, collapse whitespace."""
    return " ".join(re.sub(r"[\W_]+", " ", name.casefold()).split())


def canonical_id(text: Any) -> str:
    """``"p4"`` / ``"4"`` / ``"P4"`` -> ``"P4"``; raises :class:`SimError` otherwise."""
    m = _ID_RE.match(str(text))
    if not m:
        raise SimError(f"invalid problem id {text!r} (expected P<number>)")
    return f"P{int(m.group(1))}"


def _id_num(pid: str) -> int:
    m = _ID_RE.match(pid)
    return int(m.group(1)) if m else 0


def _clean_list(values: Iterable[Any] | None) -> list[str]:
    out: list[str] = []
    for v in values or []:
        for part in str(v).split(",") if not isinstance(v, (list, tuple)) else v:
            part = str(part).strip()
            if part and part not in out:
                out.append(part)
    return out


def _clean_paths(values: Iterable[Any] | None) -> list[str]:
    out: list[str] = []
    for v in values or []:
        v = str(v).strip()
        if v and v not in out:
            out.append(v)
    return out


def _one_line(text: Any) -> str:
    return " ".join(str(text).split())


# --------------------------------------------------------------------------- persistence


def new_ledger(project: str = "") -> dict[str, Any]:
    return {"version": LEDGER_VERSION, "project": project, "next_id": 1, "aliases": {}, "problems": []}


def normalize_ledger(data: Any) -> dict[str, Any]:
    """Validate structure loaded from disk and fill missing keys (tolerates hand edits)."""
    if not isinstance(data, dict):
        raise SimError("ledger.json must contain a JSON object")
    led = new_ledger(str(data.get("project", "")))
    led.update({k: v for k, v in data.items() if k not in led})  # keep unknown keys
    version = data.get("version", LEDGER_VERSION)
    if not isinstance(version, int) or version > LEDGER_VERSION:
        raise SimError(f"ledger.json version {version!r} is newer than this sim-harness supports")
    problems = data.get("problems", [])
    if not isinstance(problems, list):
        raise SimError("ledger.json 'problems' must be a list")
    aliases = data.get("aliases", {})
    if not isinstance(aliases, dict):
        raise SimError("ledger.json 'aliases' must be an object")
    clean: list[dict[str, Any]] = []
    for p in problems:
        if not isinstance(p, dict) or "id" not in p:
            raise SimError("every ledger problem needs an 'id'")
        p = dict(p)
        p["id"] = canonical_id(p["id"])
        p.setdefault("name", p["id"])
        p.setdefault("status", "active")
        if p["status"] not in STATUSES:
            raise SimError(f"{p['id']}: invalid status {p['status']!r}")
        for key in ("tags", "ruled_out", "attempts"):
            if not isinstance(p.setdefault(key, []), list):
                raise SimError(f"{p['id']}: {key!r} must be a list")
        if not isinstance(p.setdefault("meta", {}), dict):
            raise SimError(f"{p['id']}: 'meta' must be an object")
        p.setdefault("opened_at", "")
        p.setdefault("updated_at", p["opened_at"])
        clean.append(p)
    ids = [p["id"] for p in clean]
    if len(ids) != len(set(ids)):
        raise SimError("ledger.json contains duplicate problem ids")
    led["problems"] = clean
    led["aliases"] = {canonical_id(k): canonical_id(v) for k, v in aliases.items()}
    used = [_id_num(i) for i in ids] + [_id_num(a) for a in led["aliases"]]
    nxt = data.get("next_id", 1)
    if not isinstance(nxt, int) or isinstance(nxt, bool):
        nxt = 1
    led["next_id"] = max([nxt, 1] + [u + 1 for u in used])
    led["version"] = LEDGER_VERSION
    return led


def load_ledger(root: str) -> dict[str, Any]:
    path = _config.ledger_path(root)
    if not os.path.isfile(path):
        return new_ledger(os.path.basename(os.path.abspath(root)))
    return normalize_ledger(_config.read_json(path))


def save_ledger(root: str, ledger: dict[str, Any]) -> None:
    _config.write_json(_config.ledger_path(root), ledger)


# --------------------------------------------------------------------------- lookup


def resolve_id(ledger: dict[str, Any], pid: Any) -> str:
    """Canonicalize ``pid`` and follow ``aliases``; raise if it names no problem."""
    cur = canonical_id(pid)
    seen: set[str] = set()
    aliases = ledger.get("aliases", {})
    while cur in aliases and cur not in seen:
        seen.add(cur)
        cur = aliases[cur]
    if not any(p["id"] == cur for p in ledger["problems"]):
        raise SimError(f"unknown problem {canonical_id(pid)}")
    return cur


def get_problem(ledger: dict[str, Any], pid: Any) -> dict[str, Any]:
    real = resolve_id(ledger, pid)
    return next(p for p in ledger["problems"] if p["id"] == real)


def find_by_name(ledger: dict[str, Any], name: str) -> dict[str, Any] | None:
    key = normalize_name(name)
    if not key:
        return None
    for p in ledger["problems"]:
        if normalize_name(p["name"]) == key or any(normalize_name(a) == key for a in p.get("aka", [])):
            return p
    return None


def aliases_of(ledger: dict[str, Any], pid: str) -> list[str]:
    return sorted((a for a in ledger.get("aliases", {}) if resolve_alias_chain(ledger, a) == pid), key=_id_num)


def resolve_alias_chain(ledger: dict[str, Any], pid: str) -> str:
    cur, seen = pid, set()
    while cur in ledger.get("aliases", {}) and cur not in seen:
        seen.add(cur)
        cur = ledger["aliases"][cur]
    return cur


def _touch(problem: dict[str, Any], now: str) -> None:
    problem["updated_at"] = now


# --------------------------------------------------------------------------- mutations


@dataclass
class LogResult:
    problem: dict[str, Any]
    attempt: dict[str, Any]
    created: bool
    resolved_from: str | None = None  # alias id the caller used, if any
    warnings: list[str] = field(default_factory=list)


def _parse_meta(meta: dict[str, Any] | Sequence[str] | None) -> dict[str, str]:
    if not meta:
        return {}
    if isinstance(meta, dict):
        return {str(k).strip(): str(v).strip() for k, v in meta.items() if str(k).strip()}
    out: dict[str, str] = {}
    for item in meta:
        if "=" not in item:
            raise SimError(f"--meta expects key=value, got {item!r}")
        k, v = item.split("=", 1)
        if not k.strip():
            raise SimError(f"--meta key must not be empty in {item!r}")
        out[k.strip()] = v.strip()
    return out


def log_attempt(
    ledger: dict[str, Any],
    *,
    hypothesis: str,
    change: str,
    predicted: str,
    observed: str,
    verdict: str,
    pid: str | None = None,
    name: str | None = None,
    reverted: bool = False,
    files: Iterable[str] | None = None,
    evidence: Iterable[str] | None = None,
    tags: Iterable[str] | None = None,
    meta: dict[str, Any] | Sequence[str] | None = None,
    harness: str | None = None,
    model: str | None = None,
    meta_fields: Sequence[str] | None = None,
    now: str | None = None,
) -> LogResult:
    """Record one *evaluated* attempt. Creates ``P#`` only here (never unattempted).

    Problem resolution: ``pid`` (aliases followed) or ``name`` (normalized dedup).
    Status: ``fixed`` -> ``resolved``; any other verdict -> ``active`` (this also
    revives archived/resolved problems on regression or new work).
    """
    now = now or now_iso()
    if verdict not in VERDICTS:
        raise SimError(f"--verdict must be one of {', '.join(VERDICTS)}, got {verdict!r}")
    texts = {"hypothesis": hypothesis, "change": change, "predicted": predicted, "observed": observed}
    for k, v in texts.items():
        if not isinstance(v, str) or not v.strip():
            raise SimError(f"--{k} is required and must be non-empty (only evaluated attempts are logged)")
    if pid is not None and name is not None:
        raise SimError("pass either --id or --name, not both")
    if pid is None and (name is None or not normalize_name(name)):
        raise SimError("pass --id P# for an existing problem or --name \"...\" (with letters/digits)")

    warnings: list[str] = []
    for k, v in texts.items():
        if len(v.strip()) > SOFT_LIMIT_CHARS:
            warnings.append(
                f"--{k} is {len(v.strip())} chars (> {SOFT_LIMIT_CHARS}); keep it to 1-2 sentences and "
                "put raw logs/diffs in --evidence files"
            )
    meta_map = _parse_meta(meta)
    if meta_fields:
        unknown = [k for k in meta_map if k not in meta_fields]
        if unknown:
            warnings.append(f"meta key(s) {', '.join(unknown)} not in config.meta_fields ({', '.join(meta_fields)})")

    created = False
    resolved_from = None
    if pid is not None:
        problem = get_problem(ledger, pid)
        if problem["id"] != canonical_id(pid):
            resolved_from = canonical_id(pid)
    else:
        assert name is not None
        problem = find_by_name(ledger, name)
        if problem is None:
            new_id = f"P{ledger['next_id']}"
            ledger["next_id"] += 1
            problem = {
                "id": new_id,
                "name": _one_line(name),
                "status": "active",
                "tags": [],
                "meta": {},
                "ruled_out": [],
                "opened_at": now,
                "updated_at": now,
                "attempts": [],
            }
            ledger["problems"].append(problem)
            created = True

    attempt = {
        "attempt": max([a.get("attempt", 0) for a in problem["attempts"]] + [0]) + 1,
        "hypothesis": hypothesis.strip(),
        "change": change.strip(),
        "predicted": predicted.strip(),
        "observed": observed.strip(),
        "verdict": verdict,
        "reverted": bool(reverted),
        "files": _clean_paths(files),
        "evidence": _clean_paths(evidence),
        "harness": (harness or "").strip(),
        "model": (model or "").strip(),
        "timestamp": now,
    }
    problem["attempts"].append(attempt)
    for t in _clean_list(tags):
        if t not in problem["tags"]:
            problem["tags"].append(t)
    problem["meta"].update(meta_map)
    problem["status"] = "resolved" if verdict == "fixed" else "active"
    _touch(problem, now)
    return LogResult(problem, attempt, created, resolved_from, warnings)


def rule_out(ledger: dict[str, Any], pid: str, text: str, now: str | None = None) -> tuple[dict[str, Any], bool]:
    """Append a distilled 1-line dead end; returns ``(problem, added)`` (dedups)."""
    line = _one_line(text or "")
    if not line:
        raise SimError("rule-out text must be non-empty")
    problem = get_problem(ledger, pid)
    key = normalize_name(line)
    if any(normalize_name(r) == key for r in problem["ruled_out"]):
        return problem, False
    problem["ruled_out"].append(line)
    # The rollup distills the falsified attempts recorded *so far*; falsified attempts
    # logged later stay visible in the briefing until another rule-out covers them.
    for a in problem["attempts"]:
        if a.get("verdict") == "falsified":
            a["distilled"] = True
    _touch(problem, now or now_iso())
    return problem, True


def set_status(ledger: dict[str, Any], pid: str, status: str, now: str | None = None) -> dict[str, Any]:
    if status not in STATUSES:
        raise SimError(f"status must be one of {', '.join(STATUSES)}, got {status!r}")
    problem = get_problem(ledger, pid)
    if problem["status"] != status:
        problem["status"] = status
        _touch(problem, now or now_iso())
    return problem


def merge(ledger: dict[str, Any], src: str, dst: str, now: str | None = None) -> dict[str, Any]:
    """Merge ``src`` into ``dst`` chronologically, record ``aliases[src] = dst``."""
    now = now or now_iso()
    s_id, d_id = resolve_id(ledger, src), resolve_id(ledger, dst)
    if s_id == d_id:
        raise SimError(f"{canonical_id(src)} and {canonical_id(dst)} are already the same problem ({d_id})")
    s = get_problem(ledger, s_id)
    d = get_problem(ledger, d_id)

    tagged: list[tuple[str, int, dict[str, Any]]] = []
    for order, a in enumerate(d["attempts"]):
        tagged.append((a.get("timestamp", ""), order, a))
    base = len(tagged)
    for order, a in enumerate(s["attempts"]):
        moved = dict(a)
        moved.setdefault("origin", f"{s_id}#{a.get('attempt', order + 1)}")
        tagged.append((a.get("timestamp", ""), base + order, moved))
    tagged.sort(key=lambda t: (t[0], t[1]))
    d["attempts"] = []
    for i, (_, _, a) in enumerate(tagged, start=1):
        a = dict(a)
        a["attempt"] = i
        d["attempts"].append(a)

    for r in s["ruled_out"]:
        if all(normalize_name(r) != normalize_name(x) for x in d["ruled_out"]):
            d["ruled_out"].append(r)
    for t in s["tags"]:
        if t not in d["tags"]:
            d["tags"].append(t)
    for k, v in s["meta"].items():
        d["meta"].setdefault(k, v)
    aka = d.setdefault("aka", [])
    for n in [s["name"], *s.get("aka", [])]:
        if normalize_name(n) != normalize_name(d["name"]) and n not in aka:
            aka.append(n)
    if not aka:
        del d["aka"]
    opened = [x for x in (d.get("opened_at"), s.get("opened_at")) if x]
    if opened:
        d["opened_at"] = min(opened)
    statuses = {s["status"], d["status"]}
    d["status"] = next(st for st in STATUSES if st in statuses)
    _touch(d, now)

    ledger["problems"] = [p for p in ledger["problems"] if p["id"] != s_id]
    aliases = ledger.setdefault("aliases", {})
    for k, v in list(aliases.items()):
        if v == s_id:
            aliases[k] = d_id
    aliases[s_id] = d_id
    return d


# --------------------------------------------------------------------------- search


def _attempt_text(a: dict[str, Any]) -> str:
    parts = [a.get(k, "") for k in (*TEXT_FIELDS, "verdict", "harness", "model")]
    parts += a.get("files", []) + a.get("evidence", [])
    return " ".join(str(p) for p in parts).casefold()


def _problem_text(ledger: dict[str, Any], p: dict[str, Any]) -> str:
    parts = [p["id"], p["name"], p["status"], *p.get("aka", []), *p["tags"], *p["ruled_out"]]
    parts += [f"{k}={v}" for k, v in p["meta"].items()]
    parts += aliases_of(ledger, p["id"])
    return " ".join(str(x) for x in parts).casefold()


def find(
    ledger: dict[str, Any],
    query: str = "",
    *,
    tags: Iterable[str] | None = None,
    verdicts: Iterable[str] | None = None,
    include_archived: bool = False,
) -> list[tuple[dict[str, Any], list[dict[str, Any]]]]:
    """Search problems + attempts. Every query token must appear somewhere in the
    problem (name, tags, meta, ruled_out, attempts). Returns ``(problem, matching_attempts)``."""
    tokens = [t.casefold() for t in (query or "").split()]
    want_tags = {t.casefold() for t in _clean_list(tags)}
    want_verdicts = set(_clean_list(verdicts))
    bad = want_verdicts - set(VERDICTS)
    if bad:
        raise SimError(f"--verdict must be among {', '.join(VERDICTS)}; got {', '.join(sorted(bad))}")
    results = []
    for p in sorted(ledger["problems"], key=lambda p: _id_num(p["id"])):
        if p["status"] == "archived" and not include_archived:
            continue
        if want_tags and not want_tags <= {t.casefold() for t in p["tags"]}:
            continue
        attempts = p["attempts"]
        if want_verdicts:
            attempts = [a for a in attempts if a.get("verdict") in want_verdicts]
            if not attempts:
                continue
        ptext = _problem_text(ledger, p)
        atexts = [_attempt_text(a) for a in attempts]
        haystack = ptext + " " + " ".join(atexts)
        if not all(t in haystack for t in tokens):
            continue
        if tokens:
            matched = [a for a, txt in zip(attempts, atexts) if any(t in txt for t in tokens)]
        else:
            matched = list(attempts)
        results.append((p, matched))
    return results


# --------------------------------------------------------------------------- rendering


def _brief(text: Any, limit: int = BRIEFING_FIELD_LIMIT) -> str:
    """Single-line, length-capped, marker-safe text for the pushed briefing."""
    s = _one_line(text).replace("<!--", "&lt;!--").replace("-->", "--&gt;")
    if len(s) > limit:
        s = s[: limit - 1].rstrip() + "…"
    return s


def verdict_counts(problem: dict[str, Any]) -> str:
    counts = {v: 0 for v in VERDICTS}
    for a in problem["attempts"]:
        if a.get("verdict") in counts:
            counts[a["verdict"]] += 1
    order = ("falsified", "partial", "regressed", "fixed")
    parts = [f"{counts[v]} {v}" for v in order if counts[v]]
    return ", ".join(parts) if parts else "0 attempts"


def header_bracket(problem: dict[str, Any]) -> str:
    parts = [problem["status"]]
    if problem["tags"]:
        parts.append(", ".join(_brief(t, 40) for t in problem["tags"]))
    if problem["meta"]:
        parts.append(", ".join(f"{_brief(k, 40)}={_brief(v, 80)}" for k, v in problem["meta"].items()))
    parts.append(verdict_counts(problem))
    return " | ".join(parts)


def _evidence_suffix(a: dict[str, Any]) -> str:
    ev = a.get("evidence") or []
    if not ev:
        return ""
    return " [" + ", ".join(f"`{_brief(e, 120)}`" for e in ev) + "]"


def render_expanded(problem: dict[str, Any], max_attempts: int | None = None) -> list[str]:
    """Expanded briefing entry. Falsified attempts already distilled by a
    ``ruled_out[]`` rollup (``distilled: true``, set by :func:`rule_out`) collapse to
    one count line; ``max_attempts`` keeps only the most recent remaining attempts."""
    lines = [f"- **{problem['id']}** [{header_bracket(problem)}]: {_brief(problem['name'])}"]
    for r in problem["ruled_out"]:
        lines.append(f"  - ✗ ruled out: {_brief(r)}")
    hidden = 0
    hidden_ev: list[str] = []
    shown: list[dict[str, Any]] = []
    for a in problem["attempts"]:
        if problem["ruled_out"] and a.get("verdict") == "falsified" and a.get("distilled"):
            hidden += 1  # distilled by a ruled_out[] rollup; full detail via `sim show`
            hidden_ev.extend(e for e in a.get("evidence") or [] if e not in hidden_ev)
        else:
            shown.append(a)
    earlier = 0
    if max_attempts is not None and len(shown) > max_attempts:
        earlier = len(shown) - max_attempts
        shown = shown[earlier:]
    if earlier:
        lines.append(f"  - (+{earlier} earlier attempt(s) — `sim show {problem['id']}`)")
    for a in shown:
        verdict = a.get("verdict", "?")
        flags = " (reverted)" if a.get("reverted") else ""
        lines.append(
            f"  - A{a.get('attempt', '?')} {VERDICT_MARK.get(verdict, '?')} {verdict}{flags}: "
            f"{_brief(a.get('hypothesis', ''))} | change: {_brief(a.get('change', ''))} | "
            f"observed: {_brief(a.get('observed', ''))}{_evidence_suffix(a)}"
        )
    if hidden:
        ev = ""
        if hidden_ev:
            shown = ", ".join(f"`{_brief(e, 120)}`" for e in hidden_ev[:3])
            more = f" +{len(hidden_ev) - 3} more" if len(hidden_ev) > 3 else ""
            ev = f"; evidence: {shown}{more}"
        lines.append(f"  - (+{hidden} falsified attempt(s) distilled above{ev} — `sim show {problem['id']}`)")
    return lines


def render_index(problem: dict[str, Any]) -> str:
    return (
        f"- **{problem['id']}** [{header_bracket(problem)}]: {_brief(problem['name'])} "
        f"-> `sim show {problem['id']}`"
    )


PULL_RULE = (
    "- **Run `sim summary` first** — at the start of every task and after context compaction. It prints the "
    "current, complete briefing; this synced copy is a size-capped snapshot that harnesses may truncate or "
    "replace with a file pointer. (No `sim` on PATH? Use `python3 <sim-harness>/core/sim_cli.py summary`; see "
    "the `/sim` skill.)"
)


def _rules(cfg: dict[str, Any], pushed: bool = False) -> list[str]:
    rules = ["Rules:"]
    if pushed:
        rules.append(PULL_RULE)
    rules += [
        "- Before testing a hypothesis or modifying a tricky area, check the evaluated attempts below "
        "(run `sim show <P#>` for details). Do not repeat `falsified` attempts without new contradicting evidence.",
        "- After testing a hypothesis or landing a non-trivial fix, record the evaluated outcome with "
        "`sim log ...` (especially falsified/reverted attempts).",
    ]
    if cfg.get("tools_dir"):
        rules.append(
            f"- Before building a helper script, check Registered Tools below. Every new reusable script in "
            f"`{cfg['tools_dir']}/` must have `{cfg.get('skills_dir', '.agents/skills')}/<name>/SKILL.md`."
        )
    return rules


def _tool_count(tools: Any) -> int:
    return len(getattr(tools, "registered", []) or []) + len(getattr(tools, "failing", []) or [])


def _tool_lines(cfg: dict[str, Any], tools: Any, max_tools: int | None = None) -> list[str]:
    if not cfg.get("tools_dir"):
        return []
    lines = [f"### Registered Tools (`{cfg['tools_dir']}/` -> `{cfg.get('skills_dir', '.agents/skills')}/`)"]
    entries = [
        f"- `{t.path}` — {_brief(t.description, 200)} (`{t.skill_path}`)"
        for t in getattr(tools, "registered", []) or []
    ]
    entries += [
        f"- `{t.path}` — ⚠ UNDOCUMENTED ({t.problem}): add `{t.skill_path}`"
        for t in getattr(tools, "failing", []) or []
    ]
    if not entries:
        return [*lines, "- (none yet)"]
    if max_tools is not None and max_tools < len(entries):
        hidden = len(entries) - max_tools
        entries = entries[:max_tools] + [f"- (+{hidden} more tool(s) not pushed here — run `sim summary`)"]
    return lines + entries


def _omission_note(omitted: Sequence[dict[str, Any]]) -> str:
    active = sum(1 for p in omitted if p["status"] == "active")
    return (f"- (+{len(omitted)} more problem(s), {active} active, not pushed here to keep this file small — "
            "run `sim summary`)")


def _assemble(cfg: dict[str, Any], expanded: list[dict[str, Any]], index: list[dict[str, Any]], tools: Any,
              blocks: dict[str, list[str]], idx_lines: dict[str, str], *, pushed: bool = False,
              omitted: Sequence[dict[str, Any]] = (), max_tools: int | None = None) -> str:
    out = [BRIEFING_TITLE, "", *_rules(cfg, pushed), "", EXPANDED_HEADING]
    if expanded:
        for p in expanded:
            out.extend(blocks[p["id"]])
    elif not index and not omitted:
        out.append("- (none yet — record tested hypotheses with `sim log`)")
    elif omitted:
        out.append("- (over push_max_chars — run `sim summary` for the full briefing)")
    else:
        out.append("- (over summary budget — all problems are indexed below; run `sim show <P#>`)")
    if index or omitted:
        out += ["", INDEX_HEADING]
        out.extend(idx_lines[p["id"]] for p in index)
        if omitted:
            out.append(_omission_note(omitted))
    tool_lines = _tool_lines(cfg, tools, max_tools)
    if tool_lines:
        out += ["", *tool_lines]
    return "\n".join(out) + "\n"


def _max_fitting(n: int, fits: Callable[[int], bool]) -> int:
    """Largest ``k`` in ``[0, n]`` with ``fits(k)`` (``fits`` monotone decreasing); -1 if none."""
    if not fits(0):
        return -1
    lo, hi = 0, n
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if fits(mid):
            lo = mid
        else:
            hi = mid - 1
    return lo


def _fit_hard_cap(cfg: dict[str, Any], ranked: list[dict[str, Any]], expanded: list[dict[str, Any]], tools: Any,
                  blocks: dict[str, list[str]], idx_lines: dict[str, str], max_chars: int) -> str:
    """Shrink a pushed briefing to ``max_chars``. Detail goes first, then coverage:
    keep only the top expanded entry, then none (index lines for everything), then
    drop the lowest-priority index lines, then tool lines — each loss replaced by an
    explicit ``+N more ... run `sim summary``` note. Title + rules are always kept."""

    def render(exp: list[dict[str, Any]], shown: int, max_tools: int | None = None) -> str:
        exp_ids = {p["id"] for p in exp}
        rest = [p for p in ranked if p["id"] not in exp_ids]
        return _assemble(cfg, exp, rest[:shown], tools, blocks, idx_lines, pushed=True,
                         omitted=rest[shown:], max_tools=max_tools)

    for exp in (expanded[:1], []):
        text = render(exp, len(ranked))
        if len(text) <= max_chars:
            return text
    shown = _max_fitting(len(ranked), lambda k: len(render([], k)) <= max_chars)
    if shown >= 0:
        return render([], shown)
    max_tools = _max_fitting(_tool_count(tools), lambda k: len(render([], 0, k)) <= max_chars)
    return render([], 0, max(max_tools, 0))


def render_summary(
    ledger: dict[str, Any],
    cfg: dict[str, Any],
    tools: Any = None,
    *,
    focus: Iterable[str] | None = None,
    tags: Iterable[str] | None = None,
    budget: int | None = None,
    max_chars: int | None = None,
) -> str:
    """Agent-first briefing. Full push if it fits ``budget``; otherwise expand
    focused + most recent/tag-matching *active* problems and compress every other
    non-archived problem to a 1-line index entry (never silently dropped).

    ``max_chars`` renders the *pushed* copy synced into instruction files: it adds
    the "run `sim summary` first" rule and enforces a hard cap (see
    :func:`_fit_hard_cap`), because harnesses truncate oversized instruction files.
    ``sim summary`` itself (``max_chars=None``) is the uncapped pull path."""
    pushed = max_chars is not None
    budget = budget or int(cfg.get("summary_budget_chars", 3500))
    if max_chars is not None:
        budget = min(budget, max_chars)
    focus_ids = [resolve_id(ledger, f) for f in (focus or [])]
    focus_ids = list(dict.fromkeys(focus_ids))
    want_tags = {t.casefold() for t in _clean_list(tags)}

    def tag_hit(p: dict[str, Any]) -> bool:
        return bool(want_tags & {t.casefold() for t in p["tags"]})

    def prio(p: dict[str, Any]) -> tuple:
        group = focus_ids.index(p["id"]) - len(focus_ids) if p["id"] in focus_ids else (0 if tag_hit(p) else 1)
        return (group, _STATUS_RANK[p["status"]], _neg_ts(p.get("updated_at", "")), -_id_num(p["id"]))

    visible = [p for p in ledger["problems"] if p["status"] != "archived" or p["id"] in focus_ids]
    visible.sort(key=prio)
    blocks = {p["id"]: render_expanded(p) for p in visible}
    idx_lines = {p["id"]: render_index(p) for p in visible}

    full = _assemble(cfg, visible, [], tools, blocks, idx_lines, pushed=pushed)
    if len(full) <= budget:
        return full

    # Overflow: Push-Index + Pull-Detail. Expanded entries are capped to their most
    # recent attempts; focus always expands and the top-priority active problem
    # expands even if the index alone already exceeds the (soft) budget.
    blocks = {p["id"]: render_expanded(p, OVERFLOW_MAX_ATTEMPTS) for p in visible}
    expanded_ids = set(focus_ids)
    guaranteed = bool(expanded_ids)
    for cand in visible:
        if cand["id"] in expanded_ids or cand["status"] != "active":
            continue
        trial = expanded_ids | {cand["id"]}
        exp = [p for p in visible if p["id"] in trial]
        idx = [p for p in visible if p["id"] not in trial]
        if not guaranteed or len(_assemble(cfg, exp, idx, tools, blocks, idx_lines, pushed=pushed)) <= budget:
            expanded_ids = trial
        guaranteed = True
    expanded = [p for p in visible if p["id"] in expanded_ids]
    index = [p for p in visible if p["id"] not in expanded_ids]
    text = _assemble(cfg, expanded, index, tools, blocks, idx_lines, pushed=pushed)
    if max_chars is None or len(text) <= max_chars:
        return text
    return _fit_hard_cap(cfg, visible, expanded, tools, blocks, idx_lines, max_chars)


def _neg_ts(ts: str) -> float:
    """Negated epoch seconds of an ISO-8601 timestamp (descending sort key)."""
    try:
        return -_dt.datetime.fromisoformat(str(ts).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def render_show(ledger: dict[str, Any], problem: dict[str, Any]) -> str:
    lines = [f"{problem['id']} [{problem['status']}] {problem['name']}"]
    al = aliases_of(ledger, problem["id"])
    if al:
        lines.append(f"aliases: {', '.join(al)}")
    if problem.get("aka"):
        lines.append(f"also known as: {'; '.join(problem['aka'])}")
    if problem["tags"]:
        lines.append(f"tags: {', '.join(problem['tags'])}")
    for k, v in problem["meta"].items():
        lines.append(f"meta.{k}: {v}")
    lines.append(f"opened: {problem.get('opened_at', '')}  updated: {problem.get('updated_at', '')}")
    lines.append(f"verdicts: {verdict_counts(problem)}")
    if problem["ruled_out"]:
        lines.append("ruled out:")
        lines.extend(f"  - {r}" for r in problem["ruled_out"])
    lines.append("attempts:")
    for a in problem["attempts"]:
        prov = " ".join(x for x in (a.get("harness") and f"harness={a['harness']}", a.get("model") and f"model={a['model']}") if x)
        flags = " (reverted)" if a.get("reverted") else ""
        origin = f" (from {a['origin']})" if a.get("origin") else ""
        lines.append(f"  #{a.get('attempt')} {a.get('verdict')}{flags}{origin} — {a.get('timestamp', '')} {prov}".rstrip())
        for k in TEXT_FIELDS:
            lines.append(f"     {k}: {a.get(k, '')}")
        if a.get("files"):
            lines.append(f"     files: {', '.join(a['files'])}")
        if a.get("evidence"):
            lines.append(f"     evidence: {', '.join(a['evidence'])}")
    return "\n".join(lines) + "\n"


def render_find(results: list[tuple[dict[str, Any], list[dict[str, Any]]]]) -> str:
    if not results:
        return "No matching problems.\n"
    lines = []
    for p, attempts in results:
        lines.append(f"{p['id']} [{header_bracket(p)}]: {p['name']}")
        for a in attempts:
            lines.append(f"  #{a.get('attempt')} {a.get('verdict')}: {_one_line(a.get('hypothesis', ''))}")
    return "\n".join(lines) + "\n"
