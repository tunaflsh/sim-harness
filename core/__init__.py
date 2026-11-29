"""sim-harness core engine (Python 3.10+ stdlib only).

Modules:
    config    -- load/write ``<project>/.sim/config.json``
    ledger    -- evaluated-only SIM ledger CRUD, dedup/merge/aliases, briefing
    tool_gate -- deterministic ``tools/`` <-> ``SKILL.md`` checker
    sync      -- managed ``<!-- SIM:START -->`` block sync + VCS mode
    sim_cli   -- unified command line interface
"""

__version__ = "0.1.0"
