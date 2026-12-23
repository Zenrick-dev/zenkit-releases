#!/usr/bin/env bash
# Scheduled entry point on Windows (Git Bash). Dry-run unless REAPER_APPLY=1.
set -euo pipefail

exec 0</dev/null
if ! ( : >&2 ); then exec 2>/dev/null; fi
if ! ( : >&1 ) 2>/dev/null; then exec 1>/dev/null; fi

HERE=$(cd "$(dirname "$0")" && pwd)
REAPER="$HERE/reap.sh"
APPLY_FLAG=()
[[ "${REAPER_APPLY:-}" == 1 ]] && APPLY_FLAG=(--apply)
KEY_FILE="${NEXUS_KEY_FILE:-$HOME/.zenkit/nexus_agent_zenkit.key}"
LOG_DIR="${LOCALAPPDATA:-/c/Users/Public}/zenkit/worktree-reaper"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/run.log"
export NEXUS_KEY_FILE="$KEY_FILE"
export GIT_TERMINAL_PROMPT=0 GIT_OPTIONAL_LOCKS=0

log_before=0
[[ -f "$LOG" ]] && log_before=$(wc -c <"$LOG" | tr -d ' \n')

set +e
bash "$REAPER" "${APPLY_FLAG[@]}" --host zenrick --clones "$HOME/labs" \
  /c/Desenvolvimento "$HOME/.cache/zenkit/worktrees" "$HOME/.codex/worktrees" >>"$LOG" 2>&1
rc=$?
set -e

run_part=""
if [[ -f "$LOG" ]]; then
  if (( log_before > 0 )); then
    run_part=$(tail -c +$((log_before + 1)) "$LOG" 2>/dev/null || true)
  else
    run_part=$(cat "$LOG" 2>/dev/null || true)
  fi
fi

exit_code=$rc
if (( exit_code == 0 )); then
  summary_line=$(printf '%s\n' "$run_part" | grep -E '^worktree-reaper zenrick (apply|dry-run): removidas' | tail -1 || true)
  if [[ -z "$summary_line" ]] || [[ "$summary_line" == *interrompida* ]]; then
    exit_code=70
  fi
fi

end_tag=""
(( exit_code == 70 )) && end_tag=" (incompleta)"
end_iso=$(date -u +%Y-%m-%dT%H:%M:%SZ)
printf 'run-windows: %s fim, codigo %s%s\n' "$end_iso" "$exit_code" "$end_tag" >>"$LOG"

( printf '%s\n' "$run_part" ) 2>/dev/null || true

exit "$exit_code"