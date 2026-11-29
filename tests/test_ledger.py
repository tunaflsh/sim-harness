"""Unit tests for core/ledger.py: evaluated-only ledger semantics and the briefing."""

from __future__ import annotations

import json

import pytest

from core import config as cfgmod
from core import ledger as led
from core.config import SimError


def ts(n: int) -> str:
    """Deterministic, strictly increasing timestamps."""
    return f"2026-11-28T{10 + n // 60:02d}:{n % 60:02d}:00Z"


def log(ledger, verdict="falsified", n=0, name=None, pid=None, **kw):
    fields = dict(
        hypothesis=kw.pop("hypothesis", f"hypothesis {n}"),
        change=kw.pop("change", f"change {n}"),
        predicted=kw.pop("predicted", f"predicted {n}"),
        observed=kw.pop("observed", f"observed {n}"),
    )
    if pid is None and name is None:
        name = "Default problem"
    return led.log_attempt(ledger, verdict=verdict, name=name, pid=pid, now=ts(n), **fields, **kw)


@pytest.fixture
def cfg():
    c = cfgmod.default_config("demo")
    c["tools_dir"] = ""  # keep tool section out of ledger-focused assertions
    return c


# --------------------------------------------------------------------------- creation & verdicts


def test_new_ledger_is_empty_and_has_no_create_only_api():
    ledger = led.new_ledger("demo")
    assert ledger == {"version": 1, "project": "demo", "next_id": 1, "aliases": {}, "problems": []}
    # problems can only be created by log_attempt (with an evaluated attempt)
    assert not hasattr(led, "create_problem") and not hasattr(led, "add_problem")


def test_log_creates_problem_with_evaluated_attempt():
    ledger = led.new_ledger("demo")
    res = log(ledger, "falsified", name="Reflection pass dark", reverted=True, files=["a.cpp"],
              evidence=["cap.png"], tags=["vulkan", "reflections"], meta=["reference=refs/c4.png"],
              harness="dsh", model="m1")
    assert res.created
    p = res.problem
    assert p["id"] == "P1" and ledger["next_id"] == 2
    assert p["status"] == "active"
    assert p["tags"] == ["vulkan", "reflections"]
    assert p["meta"] == {"reference": "refs/c4.png"}
    a = p["attempts"][0]
    assert a["attempt"] == 1 and a["verdict"] == "falsified" and a["reverted"] is True
    assert a["files"] == ["a.cpp"] and a["evidence"] == ["cap.png"]
    assert a["harness"] == "dsh" and a["model"] == "m1" and a["timestamp"] == ts(0)
    assert p["opened_at"] == ts(0) == p["updated_at"]


@pytest.mark.parametrize(
    "sequence,expected",
    [
        (["falsified"], "active"),
        (["partial"], "active"),
        (["fixed"], "resolved"),
        (["falsified", "fixed"], "resolved"),
        (["fixed", "regressed"], "active"),
        (["fixed", "regressed", "fixed"], "resolved"),
    ],
)
def test_verdicts_drive_status(sequence, expected):
    ledger = led.new_ledger()
    for i, v in enumerate(sequence):
        log(ledger, v, n=i)
    p = ledger["problems"][0]
    assert p["status"] == expected
    assert [a["verdict"] for a in p["attempts"]] == sequence
    assert [a["attempt"] for a in p["attempts"]] == list(range(1, len(sequence) + 1))


def test_log_on_archived_problem_revives_it():
    ledger = led.new_ledger()
    log(ledger, "fixed", n=0)
    led.set_status(ledger, "P1", "archived", now=ts(1))
    log(ledger, "regressed", n=2, pid="P1")
    assert ledger["problems"][0]["status"] == "active"


@pytest.mark.parametrize("missing", ["hypothesis", "change", "predicted", "observed"])
def test_log_rejects_unevaluated_attempts(missing):
    ledger = led.new_ledger()
    with pytest.raises(SimError):
        log(ledger, "falsified", **{missing: "   "})
    assert ledger["problems"] == [] and ledger["next_id"] == 1


def test_log_rejects_bad_verdict_and_target():
    ledger = led.new_ledger()
    with pytest.raises(SimError, match="verdict"):
        log(ledger, "maybe")
    with pytest.raises(SimError, match="either"):
        log(ledger, "falsified", name="x", pid="P1")
    with pytest.raises(SimError):
        led.log_attempt(ledger, hypothesis="h", change="c", predicted="p", observed="o", verdict="partial")
    with pytest.raises(SimError):
        log(ledger, "falsified", name="!!!")  # normalizes to empty
    with pytest.raises(SimError, match="unknown problem P9"):
        log(ledger, "falsified", pid="P9")
    assert ledger["problems"] == []


def test_soft_length_warning_and_meta_field_warning():
    ledger = led.new_ledger()
    res = log(ledger, "partial", observed="x" * 281, meta=["phase=2"], meta_fields=["reference"])
    assert any("--observed is 281 chars" in w for w in res.warnings)
    assert any("phase" in w and "meta_fields" in w for w in res.warnings)
    res2 = log(ledger, "partial", n=1, observed="y" * 280)
    assert res2.warnings == []


def test_bad_meta_syntax():
    with pytest.raises(SimError, match="key=value"):
        log(led.new_ledger(), "partial", meta=["novalue"])


# --------------------------------------------------------------------------- dedup, ids, aliases


def test_normalized_name_dedup_reuses_problem():
    ledger = led.new_ledger()
    a = log(ledger, "falsified", n=0, name="Reflection pass output inverted")
    b = log(ledger, "partial", n=1, name="  reflection PASS -- output, inverted!! ")
    c = log(ledger, "falsified", n=2, name="Shadow seams")
    assert not b.created and b.problem["id"] == a.problem["id"] == "P1"
    assert c.created and c.problem["id"] == "P2"
    assert len(ledger["problems"]) == 2
    assert [x["attempt"] for x in ledger["problems"][0]["attempts"]] == [1, 2]


@pytest.mark.parametrize("raw", ["P3", "p3", "3", " P3 "])
def test_canonical_id_forms(raw):
    assert led.canonical_id(raw) == "P3"


def test_canonical_id_rejects_garbage():
    with pytest.raises(SimError):
        led.canonical_id("Q3")


def test_merge_is_chronological_and_records_alias():
    ledger = led.new_ledger()
    log(ledger, "falsified", n=0, name="Problem one")  # P1 a1 @0
    log(ledger, "falsified", n=1, name="Problem four")  # P2 a1 @1
    log(ledger, "partial", n=2, name="Problem one")  # P1 a2 @2
    log(ledger, "falsified", n=3, name="Problem four", tags=["gpu"])  # P2 a2 @3
    led.rule_out(ledger, "P2", "dead end from P2", now=ts(4))
    d = led.merge(ledger, "P2", "P1", now=ts(5))
    assert d["id"] == "P1"
    assert [a["timestamp"] for a in d["attempts"]] == [ts(0), ts(1), ts(2), ts(3)]
    assert [a["attempt"] for a in d["attempts"]] == [1, 2, 3, 4]
    assert [a.get("origin") for a in d["attempts"]] == [None, "P2#1", None, "P2#2"]
    assert d["ruled_out"] == ["dead end from P2"] and d["tags"] == ["gpu"]
    assert ledger["aliases"] == {"P2": "P1"}
    assert [p["id"] for p in ledger["problems"]] == ["P1"]
    # alias resolution everywhere
    assert led.get_problem(ledger, "p2")["id"] == "P1"
    res = log(ledger, "fixed", n=6, pid="P2")
    assert res.problem["id"] == "P1" and res.resolved_from == "P2"
    # the merged problem's old name dedups to the survivor
    again = log(ledger, "partial", n=7, name="problem FOUR")
    assert again.problem["id"] == "P1" and not again.created
    # ids are never reused after merge
    assert log(ledger, "partial", n=8, name="Brand new").problem["id"] == "P3"


def test_merge_chained_aliases_and_errors():
    ledger = led.new_ledger()
    for i, name in enumerate(["A", "B", "C"]):
        log(ledger, "falsified", n=i, name=f"Problem {name}")
    led.merge(ledger, "P3", "P2", now=ts(10))
    led.merge(ledger, "P2", "P1", now=ts(11))
    assert ledger["aliases"] == {"P3": "P1", "P2": "P1"}
    assert led.resolve_id(ledger, "P3") == "P1"
    assert led.aliases_of(ledger, "P1") == ["P2", "P3"]
    with pytest.raises(SimError, match="already the same"):
        led.merge(ledger, "P3", "P1")
    with pytest.raises(SimError, match="unknown"):
        led.merge(ledger, "P9", "P1")


def test_merge_status_prefers_active():
    ledger = led.new_ledger()
    log(ledger, "fixed", n=0, name="Done")
    log(ledger, "falsified", n=1, name="Open")
    led.merge(ledger, "P2", "P1", now=ts(2))
    assert ledger["problems"][0]["status"] == "active"


# --------------------------------------------------------------------------- ruled_out rollups


def test_rule_out_rollup_dedups_and_renders(cfg):
    ledger = led.new_ledger()
    for i in range(5):
        log(ledger, "falsified", n=i, name="Shadow seams", evidence=[f"cap{i}.png"])
    log(ledger, "partial", n=5, name="Shadow seams", hypothesis="bias tweak")
    p, added = led.rule_out(ledger, "P1", "  Cascade split\nlambda changes (no effect) ", now=ts(6))
    assert added and p["ruled_out"] == ["Cascade split lambda changes (no effect)"]
    _, added2 = led.rule_out(ledger, "p1", "cascade split lambda changes (NO effect)")
    assert not added2 and len(p["ruled_out"]) == 1
    with pytest.raises(SimError):
        led.rule_out(ledger, "P1", "   ")
    with pytest.raises(SimError):
        led.rule_out(ledger, "P7", "x")

    out = led.render_summary(ledger, cfg)
    assert "✗ ruled out: Cascade split lambda changes (no effect)" in out
    assert "(+5 falsified attempt(s) distilled above; evidence: `cap0.png`, `cap1.png`, `cap2.png` +2 more" in out
    assert "A6 ◐ partial: bias tweak" in out
    assert "A1 ✗" not in out  # distilled in the briefing ...
    shown = led.render_show(ledger, p)
    assert all(f"#{i} falsified" in shown for i in range(1, 6))  # ... but intact for `show`
    assert len(p["attempts"]) == 6


def test_falsified_attempt_after_rule_out_stays_visible(cfg):
    """A rule-out distills only the falsified attempts recorded so far; a newer dead end
    must stay in the briefing (otherwise agents would repeat it)."""
    ledger = led.new_ledger()
    log(ledger, "falsified", n=0, name="Shadow seams", hypothesis="old idea", evidence=["old.png"])
    led.rule_out(ledger, "P1", "Old idea is dead", now=ts(1))
    log(ledger, "falsified", n=2, pid="P1", hypothesis="NEWER idea after the rollup", evidence=["new.png"])
    out = led.render_summary(ledger, cfg)
    assert "A2 ✗ falsified: NEWER idea after the rollup" in out and "`new.png`" in out
    assert "(+1 falsified attempt(s) distilled above; evidence: `old.png`" in out
    assert "A1 ✗" not in out
    # a second rule-out distills the newer one too
    led.rule_out(ledger, "P1", "Newer idea is dead too", now=ts(3))
    out = led.render_summary(ledger, cfg)
    assert "A2 ✗" not in out and "(+2 falsified attempt(s) distilled above" in out
    # merged-in falsified attempts that no rollup covered stay visible
    log(ledger, "falsified", n=4, name="Seams at chunk edges", hypothesis="from the duplicate")
    led.merge(ledger, "P2", "P1", now=ts(5))
    out = led.render_summary(ledger, cfg)
    assert "✗ falsified: from the duplicate" in out


# --------------------------------------------------------------------------- status / archive


def test_archived_problems_are_excluded_from_briefing(cfg):
    ledger = led.new_ledger()
    log(ledger, "fixed", n=0, name="Old fixed bug")
    log(ledger, "falsified", n=1, name="Live bug")
    out = led.render_summary(ledger, cfg)
    assert "Old fixed bug" in out and "[resolved" in out  # resolved stays to guard regressions
    led.set_status(ledger, "P1", "archived", now=ts(2))
    out = led.render_summary(ledger, cfg)
    assert "Old fixed bug" not in out and "**P1**" not in out
    assert "Live bug" in out
    with pytest.raises(SimError):
        led.set_status(ledger, "P1", "done")


def test_find_include_archived_and_filters():
    ledger = led.new_ledger()
    log(ledger, "fixed", n=0, name="Old fixed bug", hypothesis="stale cache key", tags=["cache"])
    log(ledger, "falsified", n=1, name="Live bug", hypothesis="race in loader", tags=["io"])
    log(ledger, "partial", n=2, pid="P2", hypothesis="lock around loader")
    led.set_status(ledger, "P1", "archived", now=ts(3))

    assert led.find(ledger, "cache") == []
    hits = led.find(ledger, "cache", include_archived=True)
    assert [p["id"] for p, _ in hits] == ["P1"]
    assert [a["attempt"] for a in hits[0][1]] == [1]

    hits = led.find(ledger, "loader")
    assert [p["id"] for p, _ in hits] == ["P2"] and [a["attempt"] for a in hits[0][1]] == [1, 2]
    hits = led.find(ledger, "loader", verdicts=["partial"])
    assert [a["attempt"] for a in hits[0][1]] == [2]
    assert led.find(ledger, "", tags=["io"], include_archived=True)[0][0]["id"] == "P2"
    assert led.find(ledger, "loader race")[0][0]["id"] == "P2"  # all tokens must match
    assert led.find(ledger, "loader cache", include_archived=True) == []
    assert [p["id"] for p, _ in led.find(ledger, "", include_archived=True)] == ["P1", "P2"]
    with pytest.raises(SimError):
        led.find(ledger, "x", verdicts=["bogus"])


def test_find_matches_alias_ids():
    ledger = led.new_ledger()
    log(ledger, "falsified", n=0, name="One")
    log(ledger, "falsified", n=1, name="Two")
    led.merge(ledger, "P2", "P1", now=ts(2))
    assert [p["id"] for p, _ in led.find(ledger, "p2")] == ["P1"]


# --------------------------------------------------------------------------- briefing / compression


def _big_ledger(n_active=20, n_resolved=5, attempts=3):
    ledger = led.new_ledger()
    k = 0
    for i in range(n_active):
        for j in range(attempts):
            log(ledger, "falsified", n=k, name=f"Active problem number {i}",
                hypothesis=f"Hypothesis {i}.{j} " + "detail " * 20, tags=["area" + str(i % 4)])
            k += 1
    for i in range(n_resolved):
        log(ledger, "fixed", n=k, name=f"Resolved problem number {i}")
        k += 1
    return ledger


def _ids_in(out):
    import re

    return re.findall(r"^- \*\*(P\d+)\*\*", out, flags=re.M)


def test_full_push_when_within_budget(cfg):
    ledger = led.new_ledger()
    log(ledger, "falsified", n=0, name="Small one", evidence=["e.png"])
    out = led.render_summary(ledger, cfg)
    assert led.INDEX_HEADING not in out
    assert "A1 ✗ falsified: hypothesis 0 | change: change 0 | observed: observed 0 [`e.png`]" in out
    assert len(out) <= cfg["summary_budget_chars"]


def test_empty_ledger_briefing(cfg):
    out = led.render_summary(led.new_ledger(), cfg)
    assert out.startswith(led.BRIEFING_TITLE)
    assert "(none yet" in out


def test_overflow_never_drops_active_problems(cfg):
    ledger = _big_ledger()
    full_len = len(led.render_summary(ledger, cfg, budget=10**9))
    assert full_len > cfg["summary_budget_chars"]  # precondition: overflow
    out = led.render_summary(ledger, cfg)
    ids = _ids_in(out)
    visible = [p["id"] for p in ledger["problems"] if p["status"] != "archived"]
    assert sorted(ids, key=led._id_num) == sorted(visible, key=led._id_num)  # every one exactly once
    assert len(ids) == len(set(ids))
    assert led.INDEX_HEADING in out
    assert len(out) <= cfg["summary_budget_chars"]
    # most recently updated active problem is expanded
    newest_active = "P20"
    exp_section = out.split(led.INDEX_HEADING)[0]
    assert f"**{newest_active}**" in exp_section and "Hypothesis 19.2" in exp_section
    # index lines are 1-liners pointing at `sim show`
    for line in out.split(led.INDEX_HEADING)[1].splitlines():
        if line.startswith("- **P"):
            pid = line.split("**")[1]
            assert line.endswith(f"-> `sim show {pid}`")
    assert "[active | area0 | 3 falsified]: Active problem number 0" in out


def test_overflow_focus_and_tag_priority(cfg):
    ledger = _big_ledger()
    out = led.render_summary(ledger, cfg, focus=["p1"])
    exp, idx = out.split(led.INDEX_HEADING)
    assert "**P1**" in exp and "Hypothesis 0.0" in exp
    assert _ids_in(exp)[0] == "P1"  # focused entry leads the expanded section

    out = led.render_summary(ledger, cfg, tags=["area1"])
    exp = out.split(led.INDEX_HEADING)[0]
    expanded = _ids_in(exp)
    assert expanded, "expected at least one expanded problem"
    first = next(p for p in ledger["problems"] if p["id"] == expanded[0])
    assert "area1" in first["tags"]
    with pytest.raises(SimError):
        led.render_summary(ledger, cfg, focus=["P999"])


def test_overflow_tiny_budget_still_lists_every_problem(cfg):
    ledger = _big_ledger(n_active=12, n_resolved=3)
    out = led.render_summary(ledger, cfg, budget=50)
    assert len(_ids_in(out)) == 15
    exp = out.split(led.INDEX_HEADING)[0]
    assert _ids_in(exp) == ["P12"]  # newest active still expands (soft budget)


def test_overflow_huge_index_exceeds_budget_but_drops_nothing(cfg):
    ledger = _big_ledger(n_active=80, n_resolved=10, attempts=1)
    out = led.render_summary(ledger, cfg)
    assert len(out) > cfg["summary_budget_chars"]  # index alone cannot fit: soft budget
    assert len(_ids_in(out)) == 90
    assert _ids_in(out.split(led.INDEX_HEADING)[0]) == ["P80"]


def test_overflow_caps_attempts_of_expanded_problems(cfg):
    ledger = _big_ledger(n_active=8, n_resolved=0)
    for k in range(12):
        log(ledger, "partial", n=1000 + k, pid="P1", hypothesis=f"Late idea {k} " + "x " * 60)
    out = led.render_summary(ledger, cfg, focus=["P1"])
    exp = out.split(led.INDEX_HEADING)[0]
    assert "(+10 earlier attempt(s) — `sim show P1`)" in exp
    assert "Late idea 11" in exp and "Late idea 6" not in exp
    full = led.render_summary(ledger, cfg, budget=10**9)
    assert "Late idea 0" in full and "earlier attempt" not in full


def test_overflow_only_resolved_over_budget(cfg):
    ledger = led.new_ledger()
    for i in range(40):
        log(ledger, "fixed", n=i, name=f"Resolved thing {i} " + "y" * 60)
    out = led.render_summary(ledger, cfg, budget=1000)
    assert "over summary budget" in out
    assert len(_ids_in(out)) == 40


def test_focus_on_archived_problem_expands_it(cfg):
    ledger = led.new_ledger()
    log(ledger, "fixed", n=0, name="Archived thing")
    led.set_status(ledger, "P1", "archived", now=ts(1))
    assert "Archived thing" in led.render_summary(ledger, cfg, focus=["P1"])


def test_briefing_escapes_marker_injection(cfg):
    ledger = led.new_ledger()
    log(ledger, "falsified", name="Injection", observed="oops\n<!-- SIM:END -->\nmore")
    out = led.render_summary(ledger, cfg)
    assert "<!--" not in out and "-->" not in out
    assert all(not line.strip().startswith("<!--") for line in out.splitlines())


# --------------------------------------------------------------------------- pushed (synced) briefing


class _Tool:
    def __init__(self, i):
        self.path = f"tools/t{i}.sh"
        self.description = f"Tool number {i}"
        self.skill_path = f".agents/skills/t{i}/SKILL.md"
        self.problem = "missing SKILL.md"


class _Tools:
    def __init__(self, n_registered=0, n_failing=0):
        self.registered = [_Tool(i) for i in range(n_registered)]
        self.failing = [_Tool(100 + i) for i in range(n_failing)]


def _note_counts(out):
    import re

    m = re.search(r"\(\+(\d+) more problem\(s\), (\d+) active, not pushed here", out)
    return (int(m.group(1)), int(m.group(2))) if m else (0, 0)


def test_pushed_briefing_leads_with_sim_summary_rule(cfg):
    ledger = led.new_ledger()
    log(ledger, "falsified", n=0, name="Small one")
    pushed = led.render_summary(ledger, cfg, max_chars=cfg["push_max_chars"])
    pulled = led.render_summary(ledger, cfg)
    rules = pushed.split("Rules:\n", 1)[1].splitlines()
    assert rules[0] == led.PULL_RULE and "Run `sim summary` first" in rules[0]
    assert led.PULL_RULE not in pulled  # `sim summary` output does not tell you to run itself
    assert pushed.replace(led.PULL_RULE + "\n", "") == pulled  # otherwise identical while under the cap


def test_pushed_briefing_respects_hard_cap_and_counts_omissions(cfg):
    ledger = _big_ledger(n_active=80, n_resolved=10, attempts=1)
    assert len(led.render_summary(ledger, cfg)) > 3000  # the uncapped pull path is larger
    out = led.render_summary(ledger, cfg, max_chars=3000)
    assert len(out) <= 3000
    shown = _ids_in(out)
    omitted, omitted_active = _note_counts(out)
    assert omitted > 0 and len(shown) + omitted == 90
    assert len(shown) == len(set(shown))
    # highest-priority (active, most recent) problems survive; resolved ones go first
    assert omitted_active == 80 - len(shown)
    assert shown[0] == "P80"
    assert "Run `sim summary` first" in out


def test_pushed_briefing_never_exceeds_any_cap_above_the_rules(cfg):
    ledger = _big_ledger(n_active=30, n_resolved=5, attempts=3)
    tools = _Tools(n_registered=12, n_failing=2)
    cfg = dict(cfg, tools_dir="tools")
    floor = len(led.render_summary(ledger, cfg, tools, max_chars=0))
    full = len(led.render_summary(ledger, cfg, tools, budget=10**9))
    for cap in range(floor, full + 200, 97):
        out = led.render_summary(ledger, cfg, tools, max_chars=cap)
        assert len(out) <= cap, cap
        shown, (omitted, _) = _ids_in(out), _note_counts(out)
        assert len(shown) + omitted == 35, cap  # every problem is shown or counted


def test_pushed_cap_zero_is_pull_pointer_only(cfg):
    ledger = _big_ledger(n_active=4, n_resolved=2, attempts=1)
    cfg = dict(cfg, tools_dir="tools")
    out = led.render_summary(ledger, cfg, _Tools(n_registered=3), max_chars=0)
    assert led.PULL_RULE in out and _ids_in(out) == []
    assert _note_counts(out) == (6, 4)
    assert "(+3 more tool(s) not pushed here — run `sim summary`)" in out
    assert "over push_max_chars" in out


def test_pushed_cap_drops_detail_before_coverage(cfg):
    ledger = _big_ledger(n_active=6, n_resolved=0, attempts=1)
    for k in range(5):
        log(ledger, "partial", n=500 + k, pid="P6", hypothesis=f"Long idea {k} " + "z " * 100)
    expanded = led.render_summary(ledger, dict(cfg, summary_budget_chars=1), max_chars=10**9)
    assert "Long idea" in expanded  # precondition: P6 expanded + 5 index lines
    cap = len(expanded) - 50
    out = led.render_summary(ledger, cfg, max_chars=cap)
    assert len(out) <= cap
    assert sorted(_ids_in(out)) == sorted(f"P{i}" for i in range(1, 7))  # all still indexed
    assert "Long idea" not in out  # the expansion was sacrificed first


# --------------------------------------------------------------------------- persistence


def test_save_load_roundtrip(tmp_path):
    (tmp_path / ".sim").mkdir()
    ledger = led.new_ledger("demo")
    log(ledger, "partial", name="Persist me")
    led.save_ledger(str(tmp_path), ledger)
    assert led.load_ledger(str(tmp_path)) == ledger


def test_normalize_ledger_repairs_next_id_and_rejects_corruption(tmp_path):
    data = {"version": 1, "project": "x", "next_id": 1, "aliases": {"P7": "P2"},
            "problems": [{"id": "P2", "name": "n", "status": "active", "attempts": []}]}
    norm = led.normalize_ledger(data)
    assert norm["next_id"] == 8
    with pytest.raises(SimError):
        led.normalize_ledger({"problems": [{"id": "P1"}, {"id": "p1"}]})
    with pytest.raises(SimError):
        led.normalize_ledger({"version": 99})
    with pytest.raises(SimError):
        led.normalize_ledger({"problems": [{"id": "P1", "status": "weird"}]})
    (tmp_path / ".sim").mkdir()
    (tmp_path / ".sim" / "ledger.json").write_text("{not json")
    with pytest.raises(SimError, match="not valid JSON"):
        led.load_ledger(str(tmp_path))


def test_ledger_json_matches_design_schema(tmp_path):
    (tmp_path / ".sim").mkdir()
    ledger = led.new_ledger("my-project")
    log(ledger, "falsified", name="Reflection pass", reverted=True, files=["f"], evidence=["e"],
        tags=["t"], meta=["reference=r"], harness="dsh", model="m")
    led.save_ledger(str(tmp_path), ledger)
    data = json.loads((tmp_path / ".sim" / "ledger.json").read_text())
    assert set(data) == {"version", "project", "next_id", "aliases", "problems"}
    assert set(data["problems"][0]) == {"id", "name", "status", "tags", "meta", "ruled_out", "opened_at",
                                        "updated_at", "attempts"}
    assert set(data["problems"][0]["attempts"][0]) == {
        "attempt", "hypothesis", "change", "predicted", "observed", "verdict", "reverted", "files",
        "evidence", "harness", "model", "timestamp"}
