#!/bin/bash
# The manual, ordered update of the main agent's Claude Code and channel plugins (B53, acrobot 67922). Since
# channels.sh sets DISABLE_AUTOUPDATER for the main agent too, nothing updates by itself; this is the one path:
#   1. the CLI (`claude update`)
#   2. the plugin marketplace, then each channel plugin (`claude plugin update <id>`, WITHOUT -y: a changed
#      marketplace-declared install command needs a person's yes; without a TTY the command then fails and this stops)
#   3. the managed MCP allowlist guard on the main agent's own configs (mcp-leltar.py --ellenoriz --csak ...)
#   4. exit 0 and "ujraindulhatsz" only when the guard says every server that will start is covered; exit 3 and the
#      new plugin paths when it is not (the allowlist is root's: Balazs extends it, THEN the restart)
#   cd /home/marveen/marveen && bash scripts/claude-frissites.sh
# Run as the router user (marveen); it only reads the managed file. Exit 0 restart, 3 allowlist first, 1 an error.
set -uo pipefail
ROOT="${FLEET_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
CLAUDE="${CLAUDE_BIN:-$(command -v claude || true)}"
MANAGED="${MANAGED_SETTINGS:-/etc/claude-code/managed-settings.json}"
MARKETPLACE="${FRISSITES_MARKETPLACE:-claude-plugins-official}"
PLUGINS="${FRISSITENDO_PLUGINOK:-discord@claude-plugins-official telegram@claude-plugins-official}"
LELTAR=(python3 -B "$ROOT/scripts/mcp-leltar.py" --csak acrobot --csak acrobot-worker)

guard() { "${LELTAR[@]}" --ellenoriz "$MANAGED"; }
# A stop in step 1 or 2 can leave a NEW CLI or plugin behind: the guard still runs, and the restart waits for its 0
# (barracuda, #493 review).
fail() {
  echo "STOP: $*" >&2
  guard >/dev/null 2>&1
  local g=$?
  echo "NE indulj ujra, amig az MCP-or 0-t nem ad (most: $g). Ellenorzes: bash scripts/claude-frissites.sh utan, vagy kezzel: ${LELTAR[*]} --ellenoriz $MANAGED" >&2
  exit 1
}
[ -n "$CLAUDE" ] || { echo "STOP: a claude nincs a PATH-on (CLAUDE_BIN)" >&2; exit 1; }
version() { "$CLAUDE" --version 2>/dev/null | head -1; }
# The Claude Code versions whose MCP policy check the guard's model was read from (the binary itself): plugin servers
# are matched with their real path, an allow entry with ${...} is never counted, DISABLE_AUTOUPDATER skips the plugin
# auto-update. 2.1.301 (the agents' pinned binary) and 2.1.337 (the main agent's, 2026-12-07).
MERT_VERZIOK="${MERT_VERZIOK:-2.1.301 2.1.337}"

echo "== 1/3 a CLI"
old_v="$(version)"
env -u DISABLE_AUTOUPDATER "$CLAUDE" update || fail "a claude update hibaval allt meg"
new_v="$(version)"
echo "CLI: ${old_v:-?} -> ${new_v:-?}"
# warned whenever the CLI is not a measured version, changed or not (barracuda, #494 review: an earlier jump stays silent
# when the warning keys on the change)
new_num="${new_v%% *}"
case " $MERT_VERZIOK " in
  *" $new_num "*) ;;
  *) echo "FIGYELEM: a CLI ${new_num:-?} verzioja nincs a mert verziok kozott ($MERT_VERZIOK). Az MCP-or modellje (a plugin-ut kibontasa, a pontos tomb-egyezes) erre meres nelkul oroklodik; a valodi bizonyitek az elso ujraindulas utani Discord-proba, es a modellt az uj binarison ujra kell merni." ;;
esac
echo "== 2/3 a marketplace es a csatorna-pluginok"
"$CLAUDE" plugin marketplace update "$MARKETPLACE" || fail "a marketplace frissitese hibaval allt meg"
for p in $PLUGINS; do
  "$CLAUDE" plugin update "$p" || fail "a(z) $p frissitese hibaval allt meg (ha megerositest ker, azt ember dontse el)"
done
echo "== 3/3 az MCP-engedelylista ore"
guard
rc=$?
case "$rc" in
  0) echo "OK: minden indulo szerver fedett. Ujraindulhatsz." ; exit 0 ;;
  3) echo "STOP: a lista nem fed egy indulo szervert. A pluginok mostani helye:"
     "${LELTAR[@]}" | grep ' helye ' || true
     echo "Elobb a lista bovitese rootkent (Balazs, b53-mcp-engedelylista-javitas lap), UTANA az ujrainditas."
     exit 3 ;;
  *) fail "a leltar hianyos (kod $rc): egy konfig nem olvashato, az engedelylista allapota nem ismert" ;;
esac
