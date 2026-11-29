#!/usr/bin/env python3
"""``sim`` — unified sim-harness CLI for humans and any agent harness.

Usage: ``python3 core/sim_cli.py <command> ...`` or ``python3 -m core.sim_cli`` or the
``bin/sim`` shim. Run ``sim <command> -h`` for per-command help.

Exit codes: 0 success, 1 check failed (``check-tools``) or no results (``find``),
2 usage / data errors.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any, Sequence

if __package__ in (None, ""):  # executed as a script: make ``core`` importable
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))

from core import __version__  # noqa: E402
from core import config as cfgmod  # noqa: E402
from core import ledger as led  # noqa: E402
from core import sync as syncmod  # noqa: E402
from core import tool_gate  # noqa: E402
from core.config import SimError  # noqa: E402

INIT_QUESTIONS = """\
sim-harness init — 4 quick questions (Enter keeps the [default]).
"""


def _err(msg: str) -> None:
    print(f"sim: {msg}", file=sys.stderr)


def _project_root(args: argparse.Namespace) -> str:
    if args.project:
        root = os.path.abspath(args.project)
        if not cfgmod.is_initialized(root):
            raise SimError(f"{root} is not a sim-harness project (run `sim init` there first)")
        return root
    root = cfgmod.find_project_root()
    if root is None:
        raise SimError("no .sim/config.json found in this directory or any parent; run `sim init` first")
    return root


def _auto_sync(root: str, cfg: dict[str, Any], ledger: dict[str, Any], quiet: bool = False,
               wrote: bool = True) -> None:
    """Re-sync after a write. The write itself is already saved at this point, so a
    broken sync target is reported as a warning (exit stays 0) instead of an error
    that would tempt the caller to re-run — and duplicate — the write."""
    if not cfg.get("auto_sync_on_write", True):
        return
    try:
        results = syncmod.sync_all(root, cfg, ledger)
    except SimError as exc:
        results = [r for r in getattr(exc, "results", []) if not r[1].startswith("error:")]
        saved = (f"the change WAS saved to {cfgmod.SIM_DIR}/{cfgmod.LEDGER_FILE} (do not repeat it), but "
                 if wrote else "")
        _err(f"warning: {saved}{exc}. Fix the file(s), then run `sim sync`.")
    if quiet:
        return
    changed = [(path, status) for path, status in results if status != "unchanged"]
    for path, status in changed:
        print(f"synced {path} ({status})")
    if changed:
        _warn_context(root, cfg, [path for path, _ in changed])


def _warn_context(root: str, cfg: dict[str, Any], paths: list[str] | None = None) -> None:
    for msg in syncmod.context_warnings(root, cfg, paths):
        _err(f"warning: {msg}")


def _split_csv(values: Sequence[str] | None) -> list[str]:
    out: list[str] = []
    for v in values or []:
        out.extend(x.strip() for x in v.split(",") if x.strip())
    return out


def _parse_target(spec: str) -> dict[str, str]:
    path, sep, mode = spec.rpartition(":")
    if sep and mode in cfgmod.SYNC_MODES and path:
        return {"path": path, "mode": mode}
    return {"path": spec, "mode": "fenced"}


# --------------------------------------------------------------------------- init


def _ask(prompt: str, default: str) -> str:
    ans = input(f"{prompt} [{default}]: ").strip()
    return ans or default


def _interactive(cfg: dict[str, Any]) -> dict[str, Any]:
    print(INIT_QUESTIONS)
    meta = _ask("1. Optional meta fields to tag problems with (comma-separated, e.g. reference,repro,metric)",
                ",".join(cfg["meta_fields"]) or "none")
    cfg["meta_fields"] = [] if meta.lower() == "none" else _split_csv([meta])
    tools_dir = _ask("2a. Tools directory ('none' disables the tool gate)", cfg["tools_dir"] or "none")
    cfg["tools_dir"] = "" if tools_dir.lower() == "none" else tools_dir
    cfg["skills_dir"] = _ask("2b. Skills directory", cfg["skills_dir"])
    cfg["tool_gate_mode"] = _ask("2c. Tool gate mode (enforce/warn/off)", cfg["tool_gate_mode"])
    budget = _ask("3a. Summary budget (chars)", str(cfg["summary_budget_chars"]))
    try:
        cfg["summary_budget_chars"] = int(budget)
    except ValueError:
        raise SimError(f"summary budget must be an integer, got {budget!r}") from None
    cap = _ask("3b. Hard cap for the block synced into AGENTS.md etc. (chars, 0 = only the `sim summary` pointer)",
               str(cfg["push_max_chars"]))
    try:
        cfg["push_max_chars"] = int(cap)
    except ValueError:
        raise SimError(f"push cap must be an integer, got {cap!r}") from None
    auto = _ask("3c. Auto-sync AGENTS.md on every write (y/n)", "y" if cfg["auto_sync_on_write"] else "n")
    cfg["auto_sync_on_write"] = auto.lower().startswith("y")
    cfg["vcs_mode"] = _ask("4a. VCS mode (tracked = commit .sim/, local = .git/info/exclude)", cfg["vcs_mode"])
    targets = _ask("4b. Sync targets (comma-separated path[:fenced|standalone])",
                   ",".join(f"{t['path']}:{t['mode']}" for t in cfg["sync_targets"]))
    cfg["sync_targets"] = [_parse_target(t) for t in _split_csv([targets])]
    return cfg


def cmd_init(args: argparse.Namespace) -> int:
    root = os.path.abspath(args.project or os.getcwd())
    if not os.path.isdir(root):
        raise SimError(f"{root} is not a directory")
    existing = cfgmod.is_initialized(root) and not args.force
    cfg = cfgmod.load_config(root) if existing else cfgmod.default_config(os.path.basename(root))

    if args.project_name is not None:
        cfg["project"] = args.project_name
    if args.meta_fields is not None:
        cfg["meta_fields"] = _split_csv(args.meta_fields)
    if args.tools_dir is not None:
        cfg["tools_dir"] = args.tools_dir
    if args.skills_dir is not None:
        cfg["skills_dir"] = args.skills_dir
    if args.tool_gate_mode is not None:
        cfg["tool_gate_mode"] = args.tool_gate_mode
    if args.summary_budget_chars is not None:
        cfg["summary_budget_chars"] = args.summary_budget_chars
    if args.push_max_chars is not None:
        cfg["push_max_chars"] = args.push_max_chars
    if args.auto_sync is not None:
        cfg["auto_sync_on_write"] = args.auto_sync
    if args.vcs_mode is not None:
        cfg["vcs_mode"] = args.vcs_mode
    if args.sync_target:
        cfg["sync_targets"] = [_parse_target(t) for t in args.sync_target]
    if args.interactive:
        if not sys.stdin.isatty():
            raise SimError("--interactive needs a terminal; pass flags instead (see `sim init -h`)")
        cfg = _interactive(cfg)

    with cfgmod.project_lock(root):
        cfg = cfgmod.write_config(root, cfg)
        lpath = cfgmod.ledger_path(root)
        if os.path.exists(lpath):
            ledger = led.load_ledger(root)  # validate, never clobber
            created = False
        else:
            ledger = led.new_ledger(cfg["project"])
            led.save_ledger(root, ledger)
            created = True
    print(f"{'Reconfigured' if existing else 'Initialized'} sim-harness in {root}")
    print(f"  config: {cfgmod.SIM_DIR}/{cfgmod.CONFIG_FILE}")
    print(f"  ledger: {cfgmod.SIM_DIR}/{cfgmod.LEDGER_FILE} ({'created' if created else 'kept existing'})")
    for msg in syncmod.configure_vcs(root, cfg["vcs_mode"]):
        print(f"  vcs: {msg}")
    results, failed = _sync_reporting(root, cfg, ledger)
    for path, status in results:
        print(f"  sync: {path} ({status})")
    return 2 if failed else 0


def _sync_reporting(root: str, cfg: dict[str, Any], ledger: dict[str, Any] | None = None
                    ) -> tuple[list[tuple[str, str]], bool]:
    """``sync_all`` that reports per-target results even when some targets fail,
    plus warnings about instruction files large enough for harnesses to truncate."""
    try:
        results, failed = syncmod.sync_all(root, cfg, ledger), False
    except syncmod.SyncError as exc:
        if not hasattr(exc, "results"):
            raise
        _err(str(exc))
        results, failed = exc.results, True  # type: ignore[attr-defined]
    _warn_context(root, cfg)
    return results, failed


# --------------------------------------------------------------------------- write commands


def cmd_log(args: argparse.Namespace) -> int:
    root = _project_root(args)
    cfg = cfgmod.load_config(root)
    with cfgmod.project_lock(root):
        ledger = led.load_ledger(root)
        res = led.log_attempt(
            ledger,
            pid=args.id,
            name=args.name,
            hypothesis=args.hypothesis,
            change=args.change,
            predicted=args.predicted,
            observed=args.observed,
            verdict=args.verdict,
            reverted=args.reverted,
            files=args.files,
            evidence=args.evidence,
            tags=_split_csv(args.tags),
            meta=args.meta,
            harness=args.harness if args.harness is not None else os.environ.get("SIM_HARNESS", ""),
            model=args.model if args.model is not None else os.environ.get("SIM_MODEL", ""),
            meta_fields=cfg["meta_fields"],
        )
        led.save_ledger(root, ledger)
        for w in res.warnings:
            _err(f"warning: {w}")
        p = res.problem
        via = f" (via alias {res.resolved_from})" if res.resolved_from else ""
        what = "Created" if res.created else "Updated"
        print(f"{what} {p['id']}{via}: attempt {res.attempt['attempt']} {res.attempt['verdict']} -> status {p['status']}")
        _auto_sync(root, cfg, ledger)
    return 0


def cmd_rule_out(args: argparse.Namespace) -> int:
    root = _project_root(args)
    cfg = cfgmod.load_config(root)
    with cfgmod.project_lock(root):
        ledger = led.load_ledger(root)
        p, added = led.rule_out(ledger, args.id, " ".join(args.text))
        if added:
            led.save_ledger(root, ledger)
            print(f"{p['id']}: ruled out ({len(p['ruled_out'])} total)")
        else:
            print(f"{p['id']}: already ruled out (unchanged)")
        _auto_sync(root, cfg, ledger)
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    root = _project_root(args)
    cfg = cfgmod.load_config(root)
    with cfgmod.project_lock(root):
        ledger = led.load_ledger(root)
        p = led.set_status(ledger, args.id, args.status)
        led.save_ledger(root, ledger)
        print(f"{p['id']}: status {p['status']}")
        _auto_sync(root, cfg, ledger)
    return 0


def cmd_merge(args: argparse.Namespace) -> int:
    root = _project_root(args)
    cfg = cfgmod.load_config(root)
    with cfgmod.project_lock(root):
        ledger = led.load_ledger(root)
        src = led.resolve_id(ledger, args.src)
        d = led.merge(ledger, args.src, args.dst)
        led.save_ledger(root, ledger)
        print(f"Merged {src} into {d['id']} ({len(d['attempts'])} attempts); alias {src} -> {d['id']}")
        _auto_sync(root, cfg, ledger)
    return 0


def cmd_sync(args: argparse.Namespace) -> int:
    root = _project_root(args)
    cfg = cfgmod.load_config(root)
    with cfgmod.project_lock(root):
        results, failed = _sync_reporting(root, cfg)
    for path, status in results:
        print(f"{path}: {status}")
    return 2 if failed else 0


# --------------------------------------------------------------------------- read commands


def cmd_summary(args: argparse.Namespace) -> int:
    root = _project_root(args)
    cfg = cfgmod.load_config(root)
    ledger = led.load_ledger(root)
    tools = tool_gate.check_tools(root, cfg)
    sys.stdout.write(
        led.render_summary(ledger, cfg, tools, focus=_split_csv(args.focus), tags=_split_csv(args.tag), budget=args.budget)
    )
    return 0


def cmd_show(args: argparse.Namespace) -> int:
    root = _project_root(args)
    ledger = led.load_ledger(root)
    p = led.get_problem(ledger, args.id)
    if args.json:
        print(json.dumps(p, indent=2, ensure_ascii=False))
        return 0
    asked = led.canonical_id(args.id)
    if asked != p["id"]:
        print(f"({asked} is an alias of {p['id']})")
    sys.stdout.write(led.render_show(ledger, p))
    return 0


def cmd_find(args: argparse.Namespace) -> int:
    root = _project_root(args)
    ledger = led.load_ledger(root)
    results = led.find(
        ledger,
        " ".join(args.query),
        tags=_split_csv(args.tag),
        verdicts=_split_csv(args.verdict),
        include_archived=args.include_archived,
    )
    if args.json:
        print(json.dumps([{"problem": p, "matched_attempts": [a["attempt"] for a in m]} for p, m in results],
                         indent=2, ensure_ascii=False))
    else:
        sys.stdout.write(led.render_find(results))
    return 0 if results else 1


def cmd_check_tools(args: argparse.Namespace) -> int:
    root = _project_root(args)
    cfg = cfgmod.load_config(root)
    report = tool_gate.check_tools(root, cfg)
    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(tool_gate.format_report(report))
    if not args.no_sync:
        # keep the Registered Tools index (and UNDOCUMENTED nudges) in synced briefings fresh
        with cfgmod.project_lock(root):
            _auto_sync(root, cfg, led.load_ledger(root), quiet=args.json, wrote=False)
    if report.ok:
        return 0
    if cfg["tool_gate_mode"] == "warn" and not args.strict:
        return 0
    return 1


# --------------------------------------------------------------------------- parser


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("-C", "--project", metavar="DIR", default=argparse.SUPPRESS,
                        help="project root (default: nearest parent with .sim/config.json)")

    p = argparse.ArgumentParser(prog="sim", description="sim-harness: evaluated SIM ledger + tool-skill gate",
                                parents=[common])
    p.add_argument("--version", action="version", version=f"sim-harness {__version__}")
    sub = p.add_subparsers(dest="command", metavar="<command>")
    sub.required = True

    s = sub.add_parser("init", parents=[common], help="create/reconfigure .sim/ and sync AGENTS.md")
    s.add_argument("--project-name")
    s.add_argument("--meta-fields", nargs="*", metavar="KEY", help="optional meta keys (space/comma separated)")
    s.add_argument("--tools-dir", help="tools directory ('' disables the tool gate)")
    s.add_argument("--skills-dir")
    s.add_argument("--tool-gate-mode", choices=cfgmod.TOOL_GATE_MODES)
    s.add_argument("--summary-budget-chars", type=int)
    s.add_argument("--push-max-chars", type=int,
                   help="hard cap for synced blocks (0 = only the 'run sim summary' pointer)")
    s.add_argument("--auto-sync", dest="auto_sync", action="store_true", default=None)
    s.add_argument("--no-auto-sync", dest="auto_sync", action="store_false")
    s.add_argument("--vcs-mode", choices=cfgmod.VCS_MODES)
    s.add_argument("--sync-target", action="append", metavar="PATH[:MODE]",
                   help="repeatable; replaces defaults. MODE is fenced (default) or standalone")
    s.add_argument("-i", "--interactive", action="store_true", help="ask the 4 tailoring questions")
    s.add_argument("--force", action="store_true", help="reset config to defaults (+flags); ledger is kept")
    s.set_defaults(func=cmd_init)

    s = sub.add_parser("log", parents=[common], help="record an evaluated attempt")
    who = s.add_mutually_exclusive_group(required=True)
    who.add_argument("--id", help="existing problem id (aliases are followed)")
    who.add_argument("--name", help="problem name (normalized duplicates reuse the existing P#)")
    s.add_argument("--hypothesis", required=True)
    s.add_argument("--change", required=True)
    s.add_argument("--predicted", required=True)
    s.add_argument("--observed", required=True)
    s.add_argument("--verdict", required=True, choices=led.VERDICTS)
    s.add_argument("--reverted", action="store_true")
    s.add_argument("--files", nargs="+", default=[])
    s.add_argument("--evidence", nargs="+", default=[])
    s.add_argument("--tags", nargs="+", default=[])
    s.add_argument("--meta", nargs="+", default=[], metavar="KEY=VALUE")
    s.add_argument("--harness", help="free-form harness name (default: $SIM_HARNESS)")
    s.add_argument("--model", help="free-form model name (default: $SIM_MODEL)")
    s.set_defaults(func=cmd_log)

    s = sub.add_parser("rule-out", parents=[common], help="add a distilled 1-line dead end to P#")
    s.add_argument("id")
    s.add_argument("text", nargs="+")
    s.set_defaults(func=cmd_rule_out)

    s = sub.add_parser("status", parents=[common], help="set problem status")
    s.add_argument("id")
    s.add_argument("status", choices=led.STATUSES)
    s.set_defaults(func=cmd_status)

    s = sub.add_parser("merge", parents=[common], help="merge duplicate problem SRC into DST")
    s.add_argument("src")
    s.add_argument("dst")
    s.set_defaults(func=cmd_merge)

    s = sub.add_parser("summary", parents=[common], help="print the agent-first briefing")
    s.add_argument("--focus", action="append", metavar="P#")
    s.add_argument("--tag", action="append")
    s.add_argument("--budget", type=int, help="override summary_budget_chars")
    s.set_defaults(func=cmd_summary)

    s = sub.add_parser("show", parents=[common], help="full history of one problem")
    s.add_argument("id")
    s.add_argument("--json", action="store_true")
    s.set_defaults(func=cmd_show)

    s = sub.add_parser("find", parents=[common], help="search problems and attempts")
    s.add_argument("query", nargs="*")
    s.add_argument("--tag", action="append")
    s.add_argument("--verdict", action="append")
    s.add_argument("--include-archived", action="store_true")
    s.add_argument("--json", action="store_true")
    s.set_defaults(func=cmd_find)

    s = sub.add_parser("check-tools", parents=[common], help="verify tools/ scripts have SKILL.md")
    s.add_argument("--json", action="store_true")
    s.add_argument("--strict", action="store_true", help="exit 1 on failure even in warn mode")
    s.add_argument("--no-sync", action="store_true", help="do not refresh synced briefings on success")
    s.set_defaults(func=cmd_check_tools)

    s = sub.add_parser("sync", parents=[common], help="re-sync managed blocks into sync_targets")
    s.set_defaults(func=cmd_sync)
    return p


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not hasattr(args, "project"):
        args.project = None
    try:
        return int(args.func(args) or 0)
    except SimError as exc:
        _err(str(exc))
        return 2
    except KeyboardInterrupt:  # pragma: no cover
        return 130


if __name__ == "__main__":
    sys.exit(main())
