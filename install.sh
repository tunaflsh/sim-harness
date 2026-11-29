#!/usr/bin/env bash
# sim-harness installer.
#   ./install.sh              symlink adapters/antigravity -> ~/.gemini/config/plugins/sim-harness
#   ./install.sh --dry-run    print what would happen, change nothing
#   ./install.sh --uninstall  remove the symlink (only if it points at this checkout)
# Env: SIM_HARNESS_PLUGINS_DIR overrides the plugins directory (default ~/.gemini/config/plugins).
set -euo pipefail

REPO="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd -P)"
SRC="$REPO/adapters/antigravity"
PLUGINS_DIR="${SIM_HARNESS_PLUGINS_DIR:-$HOME/.gemini/config/plugins}"
DEST="$PLUGINS_DIR/sim-harness"

DRY_RUN=0
UNINSTALL=0
for arg in "$@"; do
  case "$arg" in
    --dry-run|-n) DRY_RUN=1 ;;
    --uninstall|-u) UNINSTALL=1 ;;
    -h|--help) sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "install.sh: unknown option: $arg" >&2; exit 2 ;;
  esac
done

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] $*"
  else
    "$@"
  fi
}

points_here() {
  [ -L "$DEST" ] && [ "$(readlink -f "$DEST")" = "$(readlink -f "$SRC")" ]
}

if [ "$UNINSTALL" -eq 1 ]; then
  if points_here; then
    run rm "$DEST"
    echo "Removed Antigravity plugin link $DEST"
  elif [ -e "$DEST" ] || [ -L "$DEST" ]; then
    echo "install.sh: $DEST exists but is not a symlink to $SRC; leaving it alone" >&2
    exit 1
  else
    echo "Nothing to uninstall ($DEST not present)"
  fi
  exit 0
fi

if [ ! -f "$SRC/plugin.json" ]; then
  echo "install.sh: $SRC/plugin.json missing; is this a sim-harness checkout?" >&2
  exit 1
fi

if points_here; then
  echo "Antigravity plugin already linked: $DEST -> $SRC"
elif [ -e "$DEST" ] || [ -L "$DEST" ]; then
  echo "install.sh: $DEST already exists and is not a link to $SRC; remove it first" >&2
  exit 1
else
  run mkdir -p "$PLUGINS_DIR"
  run ln -s "$SRC" "$DEST"
  echo "Linked Antigravity plugin: $DEST -> $SRC"
fi

cat <<EOF

Next steps
----------
CLI (any harness):   export PATH="$REPO/bin:\$PATH"     # provides \`sim\`
                     (or: python3 $REPO/core/sim_cli.py <command>)
Per project:         cd <project> && sim init           # writes .sim/ + AGENTS.md block
Agents:              run \`sim summary\` at task start (the /sim skill and the AGENTS.md block say so;
                     harnesses may truncate AGENTS.md), so keep \`sim\` on the agent's PATH.

Antigravity:         plugin linked above (/sim skill + optional Stop hook enforcing tools/ -> SKILL.md).
DSH / Codex CLI / OpenCode / Cursor / Claude Code:
                     AGENTS.md (or CLAUDE.md via --sync-target CLAUDE.md:fenced) is read natively.
                     Expose the /sim skill by linking the canonical skill into the harness' skills dir, e.g.
                       ln -s $REPO/skills/sim ~/.agents/skills/sim
                       ln -s $REPO/skills/sim <project>/.agents/skills/sim
EOF
