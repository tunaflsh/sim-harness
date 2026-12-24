---
trigger: model_decision
description: "Apply before bumping a minor or major version in this repository."
---

# Pre-Release Sync & Duplication Audit

Before bumping a minor or major version (`X.Y+1.0` or `X+1.0.0`), launch a read-only `research` subagent as an independent reviewer to audit changes since the last release tag and any affected surfaces across the repo.

Have the reviewer check for:
- **Code, schema, and CLI/MCP/DSH drift:** Mismatched flags, parameters, error paths, telemetry attribution, and exports across `src/app/`, `src/cli/`, `src/mcp/`, `src/dsh/`, and `src/index.ts`.
- **Docs, help, and skill drift:** Stale references or missing flags in `skills/`, `agents/`, `rules/`, `src/cli/help.ts`, `DESIGN.md`, `README.md`, and `CHANGELOG.md`.
- **Repeated or dead code:** Duplicated logic, dead helpers, unused exports, or stale residue that can be consolidated cleanly.
- **Test coverage gaps:** Missing or weak assertions for new flags, edge cases, error paths, or parity across CLI, MCP, and DSH.

Fix valid findings, rebuild `dist/`, and re-run `pnpm run typecheck && pnpm test && agy plugin validate --json .` before finalizing the release commit and signed tag.
