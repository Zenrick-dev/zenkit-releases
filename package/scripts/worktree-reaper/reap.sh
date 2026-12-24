#!/usr/bin/env bash
# Worktree reaper (DEM-ZEN-FEA-217, DEM-ZNK-FEA-364).
set -uo pipefail
_git_env_cleared=0
while IFS= read -r v; do
  [[ -n "$v" ]] || continue
  unset "$v"
  _git_env_cleared=1
done < <(git rev-parse --local-env-vars 2>/dev/null)
(( _git_env_cleared == 0 )) && unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_PREFIX
unset GIT_CEILING_DIRECTORIES GIT_NAMESPACE
export GIT_OPTIONAL_LOCKS=0
export GIT_TERMINAL_PROMPT=0

HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=reap-common.sh
source "$HERE/reap-common.sh"
APPLY=0; ARCHIVE=""; HOST="$(hostname)"; ROOTS=(); CLONE_ROOTS=(); LINK_ROOTS=(); NO_LINK_ROOTS=0; PRUNE_DEPS=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --prune-deps) PRUNE_DEPS=1 ;;
    --archive) ARCHIVE="$2"; shift ;;
    --host) HOST="$2"; shift ;;
    --clones) CLONE_ROOTS+=("$2"); shift ;;
    --link-root) LINK_ROOTS+=("$2"); shift ;;
    --no-link-roots) NO_LINK_ROOTS=1 ;;
    -h|--help) echo "usage: reap.sh [--apply] [--archive DIR] [--host NAME] [--clones ROOT]... [--link-root DIR]... [--no-link-roots] ROOT..."; exit 0 ;;
    *) ROOTS+=("$1") ;;
  esac
  shift
done
if [[ ${#ROOTS[@]} -eq 0 && ${#CLONE_ROOTS[@]} -eq 0 ]]; then
  echo "usage: reap.sh [--apply] [--archive DIR] [--host NAME] [--clones ROOT]... [--link-root DIR]... [--no-link-roots] ROOT..." >&2
  exit 64
fi
# --prune-deps --apply deletes node_modules, and a junction in a folder outside the reaped roots can point
# into one. Such a run needs the folders where links may live (--link-root), or an explicit opt-out.
if (( PRUNE_DEPS == 1 && APPLY == 1 && NO_LINK_ROOTS == 0 && ${#LINK_ROOTS[@]} == 0 )); then
  echo "recusa: --prune-deps --apply exige --link-root DIR (pasta onde pode haver junction) ou --no-link-roots" >&2
  exit 64
fi

CLEAN_S=$(( ${CLEAN_H:-48} * 3600 ))
DIRTY_S=$(( ${DIRTY_D:-7} * 86400 ))
CMD_TIMEOUT_S=${CMD_TIMEOUT_S:-60}
MAX_RUNTIME_S=${MAX_RUNTIME_S:-1500}
# Per-folder limits (DEM-ZNK-BUG-592): du of a worktree with node_modules took 34 s here.
DU_TIMEOUT_S=${DU_TIMEOUT_S:-10}
NET_TIMEOUT_S=${NET_TIMEOUT_S:-15}
DEFER_WARN_PCT=${DEFER_WARN_PCT:-20}
PRUNE_IDLE_S=$(( ${PRUNE_IDLE_H:-24} * 3600 ))
# Where the next run resumes: the first folder postponed by the time budget.
# REAPER_STATE_DIR keeps the resume cursor and the du cache apart from the scheduled run's state.
STATE_DIR=${REAPER_STATE_DIR:-}
if [[ -n "$STATE_DIR" ]]; then
  CURSOR_FILE=${REAPER_CURSOR_FILE:-$STATE_DIR/worktree-reaper.cursor}
  DU_CACHE_FILE=$STATE_DIR/du-cache.tsv
else
  CURSOR_FILE=${REAPER_CURSOR_FILE:-$HOME/.cache/zenkit/worktree-reaper.cursor}
  DU_CACHE_FILE=""
fi
DU_CACHE_MAX_AGE_S=$(( ${DU_CACHE_MAX_DAYS:-7} * 86400 ))
declare -A DU_MEM=() DU_MEM_TS=() REMOTE_HEADS=()
CURSOR_NEXT=""
NOW=$(date +%s)
DAY=$(date -u +%F)
START_ISO=$(date -u +%Y-%m-%dT%H:%M:%SZ)
START_TS=$NOW

# Per-stage clock: bash 5 EPOCHREALTIME with the point removed (microseconds, no fork).
STAGE_US=${EPOCHREALTIME//[^0-9]/}
STAGE_LINE=""
# Process-scan time (ms) and count; stages subtract the scan time they contain (cwd stage is reported apart).
CWD_MS=0; CWD_CALLS=0; CWD_MS_AT_MARK=0

removed=0; archived=0; kept=0; failed=0; deferred=0; candidates=0
freed=0; would_free=0
freed_unknown=0; would_free_unknown=0
INTERRUPTED=0

read -ra EXTRA_PROTECT <<< "${REAPER_PROTECT:-}"
PROTECT_NAMES=(Pixion-AI StabilityMatrix Kyron-VRM vm_bundles .ollama ollama "${EXTRA_PROTECT[@]}")

LINES=()
CANDIDATES=()
NON_GIT_DIRS=()
CWD_PROBE_FAILED=0

echo_line() {
  echo "$1"
  LINES+=("$1")
}

format_folder_size() {
  local sz="$1" sztag="$2"
  if [[ "$sztag" == unknown ]]; then
    echo "tamanho desconhecido"
  elif (( sz > 0 && sz < 1048576 )); then
    echo "<1 MB"
  else
    echo "$(( sz / 1048576 )) MB"
  fi
}

format_byte_summary() {
  local bytes="$1" unknown="$2" label="$3"
  if (( unknown == 0 )); then
    echo "${label} $(( bytes / 1048576 )) MB"
  elif (( bytes >= 1048576 )); then
    echo "${label} ao menos $(( bytes / 1048576 )) MB (${unknown} pasta(s) de tamanho desconhecido)"
  else
    echo "${label} tamanho desconhecido (${unknown} pasta(s))"
  fi
}

print_summary() {
  local tag="${1:-}"
  local duration=$(( $(date +%s) - START_TS ))
  local mode=$([[ $APPLY == 1 ]] && echo apply || echo dry-run)
  local extra=""
  [[ -n "$tag" ]] && extra=" ${tag}"
  local freed_s would_s
  freed_s=$(format_byte_summary "$freed" "$freed_unknown" liberado)
  would_s=$(format_byte_summary "$would_free" "$would_free_unknown" liberaria)
  local total=$(( ${#CANDIDATES[@]} + ${#NON_GIT_DIRS[@]} ))
  if (( total > 0 && deferred * 100 > DEFER_WARN_PCT * total )); then
    echo "AVISO: adiadas $deferred de $total pastas ($(( deferred * 100 / total ))%), acima de ${DEFER_WARN_PCT}%: a proxima execucao retoma daqui (aumente MAX_RUNTIME_S ou rode de novo)"
  fi
  echo "worktree-reaper $HOST $mode: removidas $removed (arquivadas antes $archived), candidatas $candidates, mantidas $kept, adiadas $deferred, falhas $failed, ${freed_s}, ${would_s}, ${duration}s${extra}"
  stage_mark avaliacao
  local cwd_s
  printf -v cwd_s '%d.%d' $(( CWD_MS / 1000 )) $(( (CWD_MS % 1000) / 100 ))
  echo "tempos $HOST $mode: cwd ${cwd_s} s (${CWD_CALLS} sonda(s))${STAGE_LINE}"
}

# Adds one stage (seconds since the previous mark) to the per-run time line (DEM-ZNK-PER-84).
stage_mark() {
  local now=${EPOCHREALTIME//[^0-9]/} ms fmt
  ms=$(( (now - STAGE_US) / 1000 - (CWD_MS - CWD_MS_AT_MARK) ))
  (( ms < 0 )) && ms=0
  printf -v fmt '%d.%d' $(( ms / 1000 )) $(( (ms % 1000) / 100 ))
  STAGE_LINE+=", $1 ${fmt} s"
  STAGE_US=$now
  CWD_MS_AT_MARK=$CWD_MS
}

on_interrupt() {
  INTERRUPTED=1
  print_summary "interrompida"
  exit 143
}
trap on_interrupt TERM INT

protected_find_prune() {
  local p
  for p in "${PROTECT_NAMES[@]}"; do
    [[ -n "$p" ]] && printf ' -o -iname %q' "$p"
  done
}


path_has_protected_component() {
  local path="$1" part
  IFS='/' read -ra parts <<< "${path//\\/\/}"
  for part in "${parts[@]}"; do
    shopt -s nocasematch
    for p in "${PROTECT_NAMES[@]}"; do
      [[ -n "$p" && "${part,,}" == "${p,,}" ]] && { shopt -u nocasematch; return 0; }
    done
    shopt -u nocasematch
  done
  return 1
}

protected_dir_match() {
  local p first=1
  for p in "${PROTECT_NAMES[@]}"; do
    [[ -z "$p" ]] && continue
    if (( first )); then printf -- '-iname %q' "$p"; first=0
    else printf -- ' -o -iname %q' "$p"; fi
  done
}

# hit | none | timeout | fail
protected_inside_state() {
  local wt="$1" dm out rc=0
  dm=$(protected_dir_match)
  [[ -z "$dm" ]] && { echo none; return; }
  # shellcheck disable=SC2086
  out=$(timeout "$CMD_TIMEOUT_S" find "$wt" -maxdepth 4 \( -name .git -o -name node_modules \) -prune -o -type d \( $dm \) -print -quit 2>/dev/null) || rc=$?
  [[ $rc -eq 124 ]] && { echo timeout; return; }
  [[ $rc -ne 0 ]] && { echo fail; return; }
  [[ -n "$out" ]] && echo hit || echo none
}

run_timeout() {
  timeout "$CMD_TIMEOUT_S" "$@"
}

mtime() { stat -c %Y "$1" 2>/dev/null || echo 0; }

last_activity() {
  local wt="$1" gd="$2" t c
  t=$(run_timeout git -C "$wt" log -1 --format=%ct) || { echo "$NOW"; return; }
  t=${t:-0}
  for f in "$gd/index" "$gd/HEAD" "$wt"; do c=$(mtime "$f"); (( c > t )) && t=$c; done
  # node_modules and .git* are pruned, not only filtered: the same entries are dropped without reading
  # their children (DEM-ZNK-PER-84). The -not filters stay, so the answer is unchanged.
  c=$(run_timeout find "$wt" -mindepth 1 -maxdepth 2 \( -name node_modules -o -path '*/.git*' \) -prune -o -not -path '*/.git*' -not -path '*/node_modules*' -not -type l -printf '%T@\n' 2>/dev/null | sort -n | tail -1)
  c=${c%.*}; (( ${c:-0} > t )) && t=$c
  echo "$t"
}

# Prints: recent | old | timeout | fail
recent_deep_file_state() {
  local wt="$1" cutoff=$(( NOW - CLEAN_S )) out rc
  out=$(timeout "$CMD_TIMEOUT_S" find "$wt" \( -name .git -o -name node_modules \) -prune -o -type f -newermt "@$cutoff" -print -quit 2>/dev/null) || rc=$?
  rc=${rc:-0}
  [[ $rc -eq 124 ]] && { echo timeout; return; }
  [[ $rc -ne 0 ]] && { echo fail; return; }
  [[ -n "$out" ]] && echo recent || echo old
}

folder_bytes() {
  local wt="$1" res sz
  if [[ -n "$DU_CACHE_FILE" && -n "${DU_MEM[$wt]:-}" ]] && (( NOW - ${DU_MEM_TS[$wt]:-0} < DU_CACHE_MAX_AGE_S )); then
    echo "${DU_MEM[$wt]} ok"
    return
  fi
  res=$(folder_bytes_measure "$wt")
  if [[ -n "$DU_CACHE_FILE" && "$res" == *" ok" ]]; then
    sz=${res% ok}
    DU_MEM[$wt]=$sz
    DU_MEM_TS[$wt]=$NOW
    mkdir -p "$(dirname "$DU_CACHE_FILE")" 2>/dev/null
    printf '%s\t%s\t%s\n' "$wt" "$sz" "$NOW" >> "$DU_CACHE_FILE"
  fi
  echo "$res"
}

folder_bytes_measure() {
  local wt="$1" out size rc=0 left du_t
  # du never outlives the run: its timeout is the smaller of DU_TIMEOUT_S and the time left to MAX_RUNTIME_S.
  left=$(( MAX_RUNTIME_S - ($(date +%s) - START_TS) ))
  (( left < 1 )) && { echo "0 unknown"; return; }
  du_t=$DU_TIMEOUT_S
  (( left < du_t )) && du_t=$left
  out=$(timeout "$du_t" du -sb "$wt" 2>/dev/null) || rc=$?
  [[ $rc -eq 124 || -z "$out" ]] && { echo "0 unknown"; return; }
  [[ $rc -ne 0 ]] && { echo "0 unknown"; return; }
  size=$(echo "$out" | cut -f1 | tr -d '\r')
  [[ -z "$size" || ! "$size" =~ ^[0-9]+$ ]] && { echo "0 unknown"; return; }
  echo "$size ok"
}

is_msys() {
  [[ "$IS_MSYS_HOST" == 1 ]]
}

load_cwd_list() {
  CWD_RAW=()
  if [[ -n "${REAPER_CWD_LIST:-}" && -r "$REAPER_CWD_LIST" ]]; then
    mapfile -t CWD_RAW < "$REAPER_CWD_LIST"
    return
  fi
  if is_msys; then
    local psout
    psout=$(powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$HERE/cwd-probe.ps1" 2>/dev/null) || psout=""
    mapfile -t CWD_RAW <<< "$psout"
    return
  fi
  mapfile -t CWD_RAW < <(for p in /proc/[0-9]*/cwd; do readlink "$p" 2>/dev/null || true; done)
}

normalize_cwd_list() {
  CWD_NORM=()
  [[ ${#CWD_RAW[@]} -eq 0 ]] && return
  local raw=() line
  for line in "${CWD_RAW[@]}"; do
    line=${line//$'\r'/}
    [[ -n "$line" ]] && raw+=("$line")
  done
  (( ${#raw[@]} == 0 )) && return
  # One batch for the whole list: a fork per process line cost about 115 s with 629 processes.
  mapfile -t CWD_NORM < <(printf '%s\n' "${raw[@]}" | light_cwd_paths_batch | sed '/^$/d')
}

CWD_PROBE_LOADED=0
# Apply-mode deletes call refresh_cwd_probe force (delete_gate): every such call scans again, so a
# delete never uses a cached answer (DEM-ZNK-PER-84 rule). Other calls reuse the scan of the run.
refresh_cwd_probe() {
  local force="${1:-}"
  if (( CWD_PROBE_LOADED == 1 )); then
    [[ "$force" == force && "$APPLY" == 1 ]] || return 0
  fi
  CWD_PROBE_FAILED=0
  CWD_RAW=(); CWD_NORM=()
  local t0=${EPOCHREALTIME//[^0-9]/}
  load_cwd_list
  normalize_cwd_list
  CWD_MS=$(( CWD_MS + (${EPOCHREALTIME//[^0-9]/} - t0) / 1000 ))
  CWD_CALLS=$(( CWD_CALLS + 1 ))
  # A failed or empty scan blocks; the old snapshot is never kept as a fallback.
  if [[ ${#CWD_NORM[@]} -eq 0 ]]; then CWD_PROBE_FAILED=1; fi
  CWD_PROBE_LOADED=1
  # Test seam: records each real probe run, so the tests can show when the probe is not needed.
  [[ -n "${REAPER_CWD_PROBE_MARK:-}" ]] && echo probe >> "$REAPER_CWD_PROBE_MARK"
  return 0
}

# Last check right before a delete: a fresh process scan every time (never a cached answer). 0 only when the
# scan succeeded and nothing runs in the path. Called after the slow steps (chmod, du, archive), right before rm.
delete_gate() {
  refresh_cwd_probe force
  (( CWD_PROBE_FAILED == 0 )) && ! cwd_blocks "$1"
}

# return 0 when removal must be blocked (cwd in use, probe failed or probe empty). The probe runs here,
# on the first removal decision that needs it: a run that never reaches a removal never starts it.
cwd_blocks() {
  refresh_cwd_probe
  [[ $CWD_PROBE_FAILED -eq 1 ]] && return 0
  local candidate="$1" c norm
  norm=$(normalize_path_for_cwd "$1")
  [[ -z "$norm" ]] && return 0
  [[ ${#CWD_NORM[@]} -eq 0 ]] && return 0
  for c in "${CWD_NORM[@]}"; do
    [[ "$c" == "$norm" || "$c" == "${norm}/"* ]] && return 0
  done
  return 1
}

declare -A SEEN_PATH=()

add_candidate() {
  local path="$1" kind="$2"
  local real; real=$(cd "$path" 2>/dev/null && pwd -P) || real="$path"
  [[ -n "${SEEN_PATH[$real]:-}" ]] && return
  SEEN_PATH[$real]=1
  CANDIDATES+=("$path|$kind")
}

find_prune=$(protected_find_prune)

discover_root() {
  local root="$1" mode="$2"
  [[ -d "$root" ]] || return
  local tmp fc=0
  tmp=$(mktemp)
  if [[ "$mode" == linked_only ]]; then
    # shellcheck disable=SC2086
    timeout "$CMD_TIMEOUT_S" find "$root" -mindepth 2 -maxdepth 5 \
      \( -path '*/.git/*' \) -prune -o \
      \( -name node_modules -o -name .venv $find_prune \) -prune -o \
      -name .git -type f -print0 >"$tmp" 2>/dev/null || fc=$?
  else
    # shellcheck disable=SC2086
    timeout "$CMD_TIMEOUT_S" find "$root" -mindepth 1 -maxdepth 5 \
      \( -path '*/.git/*' \) -prune -o \
      \( -name node_modules -o -name .venv $find_prune \) -prune -o \
      \( -name .git -type f -o -name .git -type d \) -print0 >"$tmp" 2>/dev/null || fc=$?
    for child in "$root"/*; do
      [[ -d "$child" ]] || continue
      [[ -e "$child/.git" ]] && continue
      if [[ $(find "$child" -maxdepth 3 -name .git \( -type f -o -type d \) -print -quit 2>/dev/null | wc -l) -eq 0 ]]; then
        NON_GIT_DIRS+=("$child")
      fi
    done
  fi
  [[ "$fc" -eq 124 ]] && echo_line "aviso: busca incompleta em $root"
  local gitpath kind dir
  while IFS= read -r -d '' gitpath; do
    # Same as dirname for find output ("<root>/.../.git"), without a fork per folder (about 37 ms each here).
    dir=${gitpath%/*}
    [[ -z "$dir" ]] && dir=/
    if [[ -f "$gitpath" ]]; then kind=linked; else kind=clone; fi
    add_candidate "$dir" "$kind"
  done < "$tmp"
  rm -f "$tmp"
}

if [[ -n "$DU_CACHE_FILE" && -r "$DU_CACHE_FILE" ]]; then
  while IFS=$'\t' read -r du_p du_s du_t; do
    [[ -n "$du_p" && "$du_s" =~ ^[0-9]+$ ]] || continue
    DU_MEM[$du_p]=$du_s
    DU_MEM_TS[$du_p]=${du_t:-0}
  done < "$DU_CACHE_FILE"
fi

for r in "${ROOTS[@]}"; do discover_root "$r" linked_only; done
for r in "${CLONE_ROOTS[@]}"; do discover_root "$r" clones_mode; done
stage_mark descoberta

mode=$([[ $APPLY == 1 ]] && echo apply || echo dry-run)
echo "worktree-reaper start $START_ISO $mode roots=${#ROOTS[@]} clones=${#CLONE_ROOTS[@]} candidates=${#CANDIDATES[@]}"

default_branch_ref() {
  local wt="$1" ref
  ref=$(run_timeout git -C "$wt" symbolic-ref -q refs/remotes/origin/HEAD) || true
  ref=${ref#refs/remotes/}
  [[ -n "$ref" ]] && { echo "$ref"; return; }
  run_timeout git -C "$wt" rev-parse -q --verify refs/remotes/origin/main >/dev/null && echo origin/main && return
  run_timeout git -C "$wt" rev-parse -q --verify refs/remotes/origin/master >/dev/null && echo origin/master && return
  echo ""
}

# merged | no
sha_merged() {
  local wt="$1" sha="$2" merged_ref url repo pr
  merged_ref=$(default_branch_ref "$wt")
  if [[ -n "$merged_ref" ]]; then
    run_timeout git -C "$wt" merge-base --is-ancestor "$sha" "$merged_ref" 2>/dev/null && { echo merged; return; }
  fi
  url=$(run_timeout git -C "$wt" config --get remote.origin.url 2>/dev/null) || url=""
  if command -v gh >/dev/null; then
    repo=$(github_repo_from_url "$url" 2>/dev/null) || repo=""
    if [[ -n "$repo" ]]; then
      pr=$(timeout "$NET_TIMEOUT_S" gh api "repos/$repo/commits/$sha/pulls" --jq ".[] | select(.merged_at != null and .head.sha == \"$sha\") | .merged_at" 2>/dev/null) || pr=""
      pr=$(echo "$pr" | sed '/^[[:space:]]*$/d' | head -1)
      if [[ -n "$pr" ]]; then echo merged; return; fi
    fi
  fi
  echo no
}

landed() {
  local wt="$1" kind="$2" branch state sha
  sha=$(run_timeout git -C "$wt" rev-parse HEAD) || { echo no; return; }
  state=$(sha_merged "$wt" "$sha")
  [[ "$state" == merged ]] && { echo merged; return; }
  branch=$(run_timeout git -C "$wt" rev-parse --abbrev-ref HEAD 2>/dev/null) || { echo no; return; }
  [[ "$branch" == "HEAD" ]] && { echo no; return; }
  local url heads pat
  url=$(run_timeout git -C "$wt" remote get-url origin 2>/dev/null) || url=""
  heads=$(remote_heads_cached "$wt" "$url")
  [[ "$heads" == FAIL ]] && { echo no; return; }
  pat=$'\t'"refs/heads/$branch"$'\n'
  if [[ $'\n'"$heads"$'\n' == *"$pat"* ]]; then echo no; else echo gone; fi
}

# One ls-remote per origin URL per execution (it was one per folder, 1.1 to 1.6 s each).
# A failed or timed-out listing is cached as FAIL, so those folders are kept.
remote_heads_cached() {
  local wt="$1" url="$2" out rc=0
  if [[ -n "${REMOTE_HEADS[$url]+x}" ]]; then printf '%s' "${REMOTE_HEADS[$url]}"; return; fi
  out=$(timeout "$NET_TIMEOUT_S" git -C "$wt" ls-remote --heads origin 2>/dev/null) || rc=$?
  (( rc != 0 )) && out=FAIL
  REMOTE_HEADS[$url]="$out"
  printf '%s' "$out"
}

is_network_origin() {
  local wt="$1" url
  url=$(run_timeout git -C "$wt" remote get-url origin 2>/dev/null) || return 1
  [[ "${REAPER_TEST_LOCAL_REMOTE:-}" == 1 ]] && return 0
  [[ "$url" =~ ^(https://|ssh://|git@[^:]+:) ]] && return 0
  return 1
}

clone_env_local() {
  local wt="$1" line ec out
  out=$(run_timeout git -C "$wt" ls-files -o -i --exclude-standard --directory 2>/dev/null) || ec=$?
  ec=${ec:-0}
  [[ $ec -eq 124 ]] && { echo timeout; return; }
  [[ $ec -ne 0 ]] && { echo fail; return; }
  while IFS= read -r line; do
    local base=${line##*/}
    [[ "$base" == .env ]] && { echo hit; return; }
    [[ "$base" == .env.* && "$base" != *.example && "$base" != *.sample ]] && { echo hit; return; }
  done <<< "$out"
  echo none
}

# clean | dirty | fail | timeout
git_tree_state() {
  local wt="$1" st ec=0
  st=$(run_timeout git -C "$wt" status --porcelain) || ec=$?
  [[ $ec -eq 124 ]] && { echo timeout; return; }
  [[ $ec -ne 0 ]] && { echo fail; return; }
  [[ -z "$st" ]] && echo clean || echo dirty
}

count_dirty() {
  local st="$1"
  local n
  n=$(printf '%s\n' "$st" | sed '/^[[:space:]]*$/d' | wc -l)
  echo "${n// /}"
}

unpushed_count_worktree() {
  local wt="$1" c ec
  c=$(run_timeout git -C "$wt" rev-list --count HEAD --not --remotes 2>/dev/null) || ec=$?
  ec=${ec:-0}
  [[ $ec -eq 124 ]] && { echo timeout; return; }
  [[ $ec -ne 0 ]] && { echo fail; return; }
  echo "$c"
}

unpushed_count_clone() {
  local wt="$1" c ec
  c=$(run_timeout git -C "$wt" rev-list --count HEAD --branches --tags --not --remotes 2>/dev/null) || ec=$?
  ec=${ec:-0}
  [[ $ec -eq 124 ]] && { echo timeout; return; }
  [[ $ec -ne 0 ]] && { echo fail; return; }
  echo "$c"
}

stash_state() {
  local wt="$1" out ec
  out=$(run_timeout git -C "$wt" stash list 2>/dev/null) || ec=$?
  ec=${ec:-0}
  [[ $ec -eq 124 ]] && { echo timeout; return; }
  [[ $ec -ne 0 ]] && { echo fail; return; }
  [[ -n "$out" ]] && echo has || echo none
}

worktree_count_state() {
  local wt="$1" out ec n
  out=$(run_timeout git -C "$wt" worktree list --porcelain 2>/dev/null) || ec=$?
  ec=${ec:-0}
  [[ $ec -eq 124 ]] && { echo timeout; return; }
  [[ $ec -ne 0 ]] && { echo fail; return; }
  n=$(printf '%s\n' "$out" | grep -c '^worktree ' || true)
  echo "$n"
}

clone_branches_unmerged() {
  local wt="$1" ref sha m refs ec=0
  refs=$(run_timeout git -C "$wt" for-each-ref --format='%(refname)' refs/heads 2>/dev/null) || ec=$?
  [[ $ec -eq 124 ]] && return 124
  [[ $ec -ne 0 ]] && return 2
  [[ -z "$refs" ]] && return 2
  while IFS= read -r ref; do
    [[ -z "$ref" ]] && continue
    sha=$(run_timeout git -C "$wt" rev-parse "$ref" 2>/dev/null) || return 2
    m=$(sha_merged "$wt" "$sha")
    [[ "$m" != merged ]] && { echo "${ref#refs/heads/}"; return 0; }
  done <<< "$refs"
  echo ""
}

archive_wt() {
  local wt="$1" dest="$2"
  mkdir -p "$dest/commits" || return 1
  git -C "$wt" rev-parse HEAD > "$dest/HEAD" 2>/dev/null
  git -C "$wt" rev-parse --abbrev-ref HEAD > "$dest/BRANCH" 2>/dev/null
  git -C "$wt" remote get-url origin > "$dest/REMOTE" 2>/dev/null || echo "-" > "$dest/REMOTE"
  git -C "$wt" diff HEAD --binary > "$dest/uncommitted.patch" 2>/dev/null || return 1
  local untracked; untracked=$(git -C "$wt" ls-files --others --exclude-standard -z | tr '\0' '\n' | grep -c . || true)
  if (( untracked > 0 )); then
    git -C "$wt" ls-files --others --exclude-standard -z | tar -C "$wt" --null -T - -czf "$dest/untracked.tgz" || return 1
  fi
  local base; base=$(git -C "$wt" rev-list HEAD --not --remotes | tail -1)
  if [[ -n "$base" ]]; then
    if git -C "$wt" rev-parse -q --verify "$base^" >/dev/null; then
      git -C "$wt" format-patch -q --binary -o "$dest/commits" "$base^..HEAD" || return 1
    else
      git -C "$wt" format-patch -q --binary -o "$dest/commits" --root HEAD || return 1
    fi
  fi
  [[ -s "$dest/HEAD" ]]
}

strip_symlinks() {
  local wt="$1" link win
  while IFS= read -r -d '' link; do
    rm -f "$link" 2>/dev/null || true
    if [[ -e "$link" || -L "$link" ]] && is_msys; then
      win=$(cygpath -w "$link" 2>/dev/null) || win="$link"
      MSYS_NO_PATHCONV=1 cmd /c rmdir "$win" 2>/dev/null || true
    fi
    [[ -e "$link" || -L "$link" ]] && return 1
  done < <(find "$wt" -type l -print0 2>/dev/null)
  return 0
}

verdict_keep() {
  local wt="$1" reason="$2" idle="$3" dirty="$4" unpushed="$5"
  local h=$(( idle / 3600 ))
  echo_line "keep $wt ($reason; ${h}h parada, $dirty alterações, $unpushed commits fora do remoto)"
  kept=$((kept+1))
}

unbump_candidate() {
  (( candidates > 0 )) && candidates=$((candidates - 1))
}

git_fail_or_timeout_keep() {
  local wt="$1" state="$2" idle="$3"
  if [[ "$state" == timeout ]]; then verdict_keep "$wt" "tempo esgotado" "$idle" 0 0
  else verdict_keep "$wt" "git falhou" "$idle" 0 0; fi
}

# The process scans run after the last dirty check, so the git state is read again right before the last
# delete gate. Prints clean, or the reason the folder must stay: dirty, unpushed, fail or timeout.
final_git_recheck() {
  local wt="$1" kind="$2" gs uc
  gs=$(git_tree_state "$wt")
  [[ "$gs" == clean ]] || { echo "$gs"; return; }
  if [[ "$kind" == linked ]]; then uc=$(unpushed_count_worktree "$wt"); else uc=$(unpushed_count_clone "$wt"); fi
  case "$uc" in
    fail|timeout) echo "$uc" ;;
    0) echo clean ;;
    *) echo unpushed ;;
  esac
}

# Keeps the folder when final_git_recheck found work that appeared after the last check.
# Prints the first file of the copy (tracked or not ignored) saved after the reference file; fails when none is.
# A missing reference counts as older than every file: the copy is kept.
files_newer_than() {
  local wt="$1" ref="$2" f
  while IFS= read -r -d '' f; do
    if [[ -e "$wt/$f" && ( "$wt/$f" -nt "$ref" || ! -e "$ref" ) ]]; then printf '%s\n' "$f"; return 0; fi
  done < <(git -C "$wt" ls-files --cached --others --exclude-standard -z)
  return 1
}

final_git_keep() {
  local wt="$1" state="$2" idle="$3" dirty="$4" unpushed="$5"
  unbump_candidate
  case "$state" in
    fail|timeout) git_fail_or_timeout_keep "$wt" "$state" "$idle" ;;
    dirty) verdict_keep "$wt" "suja antes de remover" "$idle" "$dirty" "$unpushed" ;;
    *) verdict_keep "$wt" "unpushed antes de remover" "$idle" "$dirty" "$unpushed" ;;
  esac
}

cwd_block_verdict() {
  local wt="$1" idle="$2" dirty="$3" unpushed="$4"
  if [[ $CWD_PROBE_FAILED -eq 1 ]]; then verdict_keep "$wt" "sonda de processos falhou" "$idle" "$dirty" "$unpushed"
  else verdict_keep "$wt" "processo em uso" "$idle" "$dirty" "$unpushed"; fi
}

maybe_archive_linked() {
  local wt="$1" gd="$2" idle="$3" dirty="$4" unpushed="$5"
  local h=$(( idle / 3600 ))
  if [[ -z "$ARCHIVE" ]]; then
    verdict_keep "$wt" "suja ou sem --archive" "$idle" "$dirty" "$unpushed"
    return 0
  fi
  if (( idle <= DIRTY_S )); then verdict_keep "$wt" "suja recente" "$idle" "$dirty" "$unpushed"; return 0; fi
  if cwd_blocks "$wt"; then cwd_block_verdict "$wt" "$idle" "$dirty" "$unpushed"; return 0; fi
  candidates=$((candidates+1))
  local sz sztag; read -r sz sztag < <(folder_bytes "$wt")
  local szdisp; szdisp=$(format_folder_size "$sz" "$sztag")
  if (( APPLY == 0 )); then
    if [[ "$sztag" == unknown ]]; then would_free_unknown=$((would_free_unknown + 1))
    else would_free=$((would_free + sz)); fi
    echo_line "would-archive $wt (linked, no, ${h}h parada, $szdisp)"
    return 0
  fi
  refresh_cwd_probe force
  if [[ $CWD_PROBE_FAILED -eq 1 ]]; then
    unbump_candidate
    verdict_keep "$wt" "sonda de processos falhou" "$idle" "$dirty" "$unpushed"
    return 0
  fi
  if cwd_blocks "$wt"; then
    unbump_candidate
    verdict_keep "$wt" "processo em uso" "$idle" "$dirty" "$unpushed"
    return 0
  fi
  local slug; slug=$(printf '%s' "$wt" | sed 's#^/##; s#[/:\\ ]#_#g')
  if ! archive_wt "$wt" "$ARCHIVE/$DAY/$slug"; then
    unbump_candidate
    echo_line "FAIL-archive $wt (mantida)"
    failed=$((failed+1))
    return 0
  fi
  archived=$((archived+1))
  ARCHIVE_REF="$ARCHIVE/$DAY/$slug/HEAD"
  remove_linked "$wt" "$gd" "$idle" "$dirty" "$unpushed" archive "$sz" "$sztag"
  return 0
}

evaluate_one() {
  local wt="$1" kind="$2"
  if (( ${EPOCHSECONDS:-$(date +%s)} - START_TS >= MAX_RUNTIME_S )); then
    echo_line "keep $wt (adiada por tempo)"
    deferred=$((deferred+1))
    [[ -z "$CURSOR_NEXT" ]] && CURSOR_NEXT="$wt"
    return
  fi

  if path_has_protected_component "$wt"; then verdict_keep "$wt" "protegida" 0 0 0; return; fi
  local gd is_linked=0 is_clone=0
  if [[ -f "$wt/.git" ]]; then
    gd=$(run_timeout git -C "$wt" rev-parse --absolute-git-dir) || { verdict_keep "$wt" "git ilegível" 0 0 0; return; }
    if [[ "$gd" == */worktrees/* ]]; then is_linked=1
    else
      verdict_keep "$wt" "clone fora de --clones" 0 0 0
      return
    fi
  elif [[ -d "$wt/.git" ]]; then
    gd="$wt/.git"
    is_clone=1
    local under_clones=0
    for cr in "${CLONE_ROOTS[@]}"; do
      [[ "$wt" == "$cr"/* ]] && under_clones=1 && break
    done
    [[ $under_clones -eq 0 ]] && { verdict_keep "$wt" "clone fora de --clones" 0 0 0; return; }
  else
    return 0
  fi

  if [[ -f "$gd/locked" ]]; then verdict_keep "$wt" "locked" 0 0 0; return; fi

  local idle=$(( NOW - $(last_activity "$wt" "$gd") ))
  local h=$(( idle / 3600 ))
  local dirty=0 unpushed=0 gstate st

  # Cheap verdict first: a folder touched within CLEAN_S needs no deep scan (DEM-ZNK-BUG-592).
  if (( idle <= CLEAN_S )); then verdict_keep "$wt" "ativa recente" "$idle" 0 0; return; fi
  # Safety scans run before any action (archive or removal), never skipped.
  local pis; pis=$(protected_inside_state "$wt")
  case "$pis" in
    hit) verdict_keep "$wt" "contém pasta protegida" "$idle" 0 0; return ;;
    timeout) verdict_keep "$wt" "tempo esgotado" "$idle" 0 0; return ;;
    fail) verdict_keep "$wt" "busca falhou" "$idle" 0 0; return ;;
  esac

  gstate=$(git_tree_state "$wt")
  case "$gstate" in
    fail|timeout) git_fail_or_timeout_keep "$wt" "$gstate" "$idle"; return ;;
    dirty)
      st=$(run_timeout git -C "$wt" status --porcelain 2>/dev/null || true)
      dirty=$(count_dirty "$st")
      if [[ $is_linked -eq 1 ]]; then maybe_archive_linked "$wt" "$gd" "$idle" "$dirty" "$unpushed"
      else verdict_keep "$wt" "suja ou sem --archive" "$idle" "$dirty" "$unpushed"; fi
      return ;;
  esac

  if [[ $is_linked -eq 1 ]]; then
    local uc; uc=$(unpushed_count_worktree "$wt")
    case "$uc" in
      fail|timeout) git_fail_or_timeout_keep "$wt" "$uc" "$idle"; return ;;
      *)
        unpushed=$uc
        if (( unpushed > 0 )); then maybe_archive_linked "$wt" "$gd" "$idle" 0 "$unpushed"; return; fi
        ;;
    esac
    unpushed=0
  else
    local uc; uc=$(unpushed_count_clone "$wt")
    case "$uc" in
      fail|timeout) git_fail_or_timeout_keep "$wt" "$uc" "$idle"; return ;;
      *)
        unpushed=$uc
        if (( unpushed > 0 )); then verdict_keep "$wt" "commits fora do remoto" "$idle" 0 "$unpushed"; return; fi
        ;;
    esac
    local ss; ss=$(stash_state "$wt")
    case "$ss" in
      fail|timeout) git_fail_or_timeout_keep "$wt" "$ss" "$idle"; return ;;
      has) verdict_keep "$wt" "stash" "$idle" 0 0; return ;;
    esac
    local wc; wc=$(worktree_count_state "$wt")
    case "$wc" in
      fail|timeout) git_fail_or_timeout_keep "$wt" "$wc" "$idle"; return ;;
      *)
        [[ "$wc" -ne 1 ]] && { verdict_keep "$wt" "multiplos worktrees" "$idle" 0 0; return; }
        ;;
    esac
    if ! is_network_origin "$wt"; then verdict_keep "$wt" "origin local" "$idle" 0 0; return; fi
    local es; es=$(clone_env_local "$wt")
    case "$es" in
      fail|timeout) git_fail_or_timeout_keep "$wt" "$es" "$idle"; return ;;
      hit) verdict_keep "$wt" "env local" "$idle" 0 0; return ;;
    esac
    local bu="" bu_ec=0
    bu=$(clone_branches_unmerged "$wt") || bu_ec=$?
    if [[ $bu_ec -eq 124 ]]; then git_fail_or_timeout_keep "$wt" timeout "$idle"; return; fi
    if [[ $bu_ec -ne 0 ]]; then git_fail_or_timeout_keep "$wt" fail "$idle"; return; fi
    [[ -n "$bu" ]] && { verdict_keep "$wt" "branch nao merged: $bu" "$idle" 0 0; return; }
    unpushed=0
  fi

  local dfs; dfs=$(recent_deep_file_state "$wt")
  case "$dfs" in
    recent) verdict_keep "$wt" "arquivo recente" "$idle" 0 "$unpushed"; return ;;
    timeout) verdict_keep "$wt" "tempo esgotado" "$idle" 0 "$unpushed"; return ;;
    fail) verdict_keep "$wt" "busca falhou" "$idle" 0 "$unpushed"; return ;;
  esac
  local state; state=$(landed "$wt" "$kind")
  if [[ "$state" == no ]]; then verdict_keep "$wt" "branch nao merged nem gone" "$idle" 0 "$unpushed"; return; fi
  if [[ "$is_clone" -eq 1 && "$state" == gone ]]; then verdict_keep "$wt" "gone em clone" "$idle" 0 "$unpushed"; return; fi

  refresh_cwd_probe
  if cwd_blocks "$wt"; then cwd_block_verdict "$wt" "$idle" 0 "$unpushed"; return; fi

  candidates=$((candidates+1))
  local sz sztag; read -r sz sztag < <(folder_bytes "$wt")
  local szdisp; szdisp=$(format_folder_size "$sz" "$sztag")
  if (( APPLY == 0 )); then
    if [[ "$sztag" == unknown ]]; then would_free_unknown=$((would_free_unknown + 1))
    else would_free=$((would_free + sz)); fi
    echo_line "would-remove $wt ($kind, $state, ${h}h parada, $szdisp)"
    return
  fi

  gstate=$(git_tree_state "$wt")
  if [[ "$gstate" != clean ]]; then
    unbump_candidate
    if [[ "$gstate" == fail || "$gstate" == timeout ]]; then git_fail_or_timeout_keep "$wt" "$gstate" "$idle"
    else verdict_keep "$wt" "suja antes de remover" "$idle" 0 "$unpushed"; fi
    return
  fi
  if [[ $is_linked -eq 1 ]]; then
    uc=$(unpushed_count_worktree "$wt")
    if [[ "$uc" == fail || "$uc" == timeout ]]; then unbump_candidate; git_fail_or_timeout_keep "$wt" "$uc" "$idle"; return; fi
    (( uc > 0 )) && { unbump_candidate; verdict_keep "$wt" "unpushed antes de remover" "$idle" 0 "$uc"; return; }
  else
    uc=$(unpushed_count_clone "$wt")
    if [[ "$uc" == fail || "$uc" == timeout ]]; then unbump_candidate; git_fail_or_timeout_keep "$wt" "$uc" "$idle"; return; fi
    (( uc > 0 )) && { unbump_candidate; verdict_keep "$wt" "unpushed antes de remover" "$idle" 0 "$uc"; return; }
  fi
  refresh_cwd_probe force
  if [[ $CWD_PROBE_FAILED -eq 1 ]]; then
    unbump_candidate
    verdict_keep "$wt" "sonda de processos falhou" "$idle" 0 "$unpushed"
    return
  fi
  if cwd_blocks "$wt"; then
    unbump_candidate
    verdict_keep "$wt" "processo em uso" "$idle" 0 "$unpushed"
    return
  fi

  if [[ $is_linked -eq 1 ]]; then remove_linked "$wt" "$gd" "$idle" 0 "$unpushed" remove "$sz" "$sztag"
  else remove_clone "$wt" "$idle" "$state" "$sz" "$sztag"; fi
}

remove_linked() {
  local wt="$1" gd="$2" idle="$3" dirty="$4" unpushed="$5" action="$6" size="${7:-0}" sztag="${8:-ok}"
  local h=$(( idle / 3600 ))
  local szdisp; szdisp=$(format_folder_size "$size" "$sztag")
  if ! delete_gate "$wt"; then unbump_candidate; cwd_block_verdict "$wt" "$idle" "$dirty" "$unpushed"; return; fi
  # Both checks run before strip_symlinks: a tracked symlink is still in the tree when git is read, and the
  # links of a kept folder are not touched.
  # An archive removal already saved the work (dirty or unpushed is its reason to run), so only a clean removal
  # is rechecked: its clean verdict is what the process scans could have changed.
  if [[ "$action" == remove ]]; then
    local fg; fg=$(final_git_recheck "$wt" linked)
    if [[ "$fg" != clean ]]; then final_git_keep "$wt" "$fg" "$idle" "$dirty" "$unpushed"; return; fi
  fi
  # A file saved after the archive was made is not in it: the folder stays, and the archive count goes back.
  local newer=""
  if [[ "$action" == archive ]] && newer=$(files_newer_than "$wt" "$ARCHIVE_REF"); then
    archived=$((archived-1)); unbump_candidate
    verdict_keep "$wt" "gravado depois do arquivamento: $newer" "$idle" "$dirty" "$unpushed"
    return
  fi
  strip_symlinks "$wt" || { unbump_candidate; echo_line "FAIL-remove $wt"; failed=$((failed+1)); return; }
  local common; common=$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
  chmod -R u+w "$wt" "$gd" 2>/dev/null
  if ! delete_gate "$wt"; then unbump_candidate; cwd_block_verdict "$wt" "$idle" "$dirty" "$unpushed"; return; fi
  git --git-dir="$common" worktree remove --force "$wt" 2>/dev/null || rm -rf "$wt"
  [[ -d "$gd" && ! -d "$wt" ]] && rm -rf "$gd"
  git --git-dir="$common" worktree prune 2>/dev/null
  if [[ ! -e "$wt" && ! -e "$gd" ]]; then
    echo_line "$action $wt (linked, , ${h}h parada, $szdisp)"
    removed=$((removed+1))
    if [[ "$sztag" == unknown ]]; then freed_unknown=$((freed_unknown + 1))
    else freed=$((freed + size)); fi
  else
    unbump_candidate
    echo_line "FAIL-remove $wt"; failed=$((failed+1))
  fi
}

remove_clone() {
  local wt="$1" idle="$2" state="$3" size="$4" sztag="${5:-ok}"
  local h=$(( idle / 3600 ))
  local szdisp; szdisp=$(format_folder_size "$size" "$sztag")
  if ! delete_gate "$wt"; then unbump_candidate; cwd_block_verdict "$wt" "$idle" 0 0; return; fi
  # The recheck runs before strip_symlinks, so a tracked symlink is still in the tree when git reads it.
  local fg; fg=$(final_git_recheck "$wt" clone)
  if [[ "$fg" != clean ]]; then final_git_keep "$wt" "$fg" "$idle" 0 0; return; fi
  strip_symlinks "$wt" || { unbump_candidate; echo_line "FAIL-remove $wt"; failed=$((failed+1)); return; }
  chmod -R u+w "$wt" 2>/dev/null
  if ! delete_gate "$wt"; then unbump_candidate; cwd_block_verdict "$wt" "$idle" 0 0; return; fi
  rm -rf -- "$wt"
  if [[ ! -e "$wt" ]]; then
    echo_line "remove $wt (clone, $state, ${h}h parada, $szdisp)"
    removed=$((removed+1))
    if [[ "$sztag" == unknown ]]; then freed_unknown=$((freed_unknown + 1))
    else freed=$((freed + size)); fi
  else
    unbump_candidate
    echo_line "FAIL-remove $wt"; failed=$((failed+1))
  fi
}

# Link safety for --prune-deps (DEM-ZNK-BUG-592). A probe error, a timeout, or an unreadable folder
# always means keep: nothing is pruned through a link, and nothing is deleted on doubt.
PROBE="$HERE/reparse-probe.ps1"
PRUNE_PROBE_TIMEOUT_S=${PRUNE_PROBE_TIMEOUT_S:-300}
PRUNE_SCAN_TIMEOUT_S=${PRUNE_SCAN_TIMEOUT_S:-600}
LINK_TARGETS=()

# Comparable form of a path: lowercase, forward slashes, no trailing slash.
norm_path() {
  local p="$1"
  if is_msys; then p=$(cygpath -m "$p" 2>/dev/null) || return 1; fi
  p=$(printf '%s' "$p" | tr 'A-Z' 'a-z' | tr '\\' '/')
  printf '%s' "${p%/}"
}

# Prints clean, reparse, or error for a folder and everything under it.
probe_self() {
  local p="$1" rc=0 win out found
  if is_msys; then
    win=$(cygpath -w "$p" 2>/dev/null) || { echo error; return 0; }
    out=$(timeout "$PRUNE_PROBE_TIMEOUT_S" powershell.exe -NoProfile -ExecutionPolicy Bypass \
      -File "$(cygpath -w "$PROBE")" -Mode self -Path "$win" 2>/dev/null) || rc=$?
    case $rc in
      0) if printf '%s' "$out" | tr -d '\r' | grep -qx 'CLEAN'; then echo clean; else echo error; fi ;;
      2) echo reparse ;;
      *) echo error ;;
    esac
    return 0
  fi
  found=$(find "$p" -type l -print -quit 2>/dev/null) || { echo error; return 0; }
  if [[ -n "$found" ]]; then echo reparse; else echo clean; fi
}

# Fills LINK_TARGETS with the target of every junction or link under the roots. Returns 1 when any
# root cannot be read in full, or a scan times out, so the caller prunes nothing. Link roots (--link-root)
# are scanned only; they are never candidates. The scans do not follow links.
collect_link_targets() {
  local root out rc line
  LINK_TARGETS=()
  for root in "$@"; do
    rc=0
    if is_msys; then
      out=$(timeout "$PRUNE_SCAN_TIMEOUT_S" powershell.exe -NoProfile -ExecutionPolicy Bypass \
        -File "$(cygpath -w "$PROBE")" -Mode targets -Path "$(cygpath -w "$root")" 2>/dev/null) || rc=$?
    else
      out=$(timeout "$PRUNE_SCAN_TIMEOUT_S" find "$root" -type l -exec readlink -f {} \; 2>/dev/null) || rc=$?
      out=$(printf '%s\n' "$out" | sed 's/^/TARGET /')
    fi
    (( rc != 0 )) && return 1
    while IFS= read -r line; do
      line=$(printf '%s' "$line" | tr -d '\r')
      [[ "$line" == TARGET\ * ]] || continue
      LINK_TARGETS+=("$(norm_path "${line#TARGET }")")
    done <<< "$out"
  done
  return 0
}

# True when some junction or link elsewhere under the roots points at this path or inside it.
is_link_target() {
  local key t
  key=$(norm_path "$1") || return 0
  for t in "${LINK_TARGETS[@]}"; do
    [[ "$t" == "$key" || "$t" == "$key"/* ]] && return 0
  done
  return 1
}

# Rename-first removal. A rename fails while the folder is in use, so 1 means keep. The renamed folder
# is probed again, and only it is deleted: 0 removed, 1 in use, 2 link found (renamed back), 3 delete failed.
retire_folder() {
  local nm="$1" pruning="$2" state
  mv -- "$nm" "$pruning" 2>/dev/null || return 1
  state=$(probe_self "$pruning")
  if [[ "$state" != clean ]]; then
    mv -- "$pruning" "$nm" 2>/dev/null
    return 2
  fi
  chmod -R u+w "$pruning" 2>/dev/null
  # Gate after the rename and the link probe, right before the delete. 4: a process is in the folder;
  # the folder goes back under its name.
  if ! { delete_gate "$nm" && delete_gate "$pruning"; }; then
    mv -- "$pruning" "$nm" 2>/dev/null
    return 4
  fi
  rm -rf -- "$pruning"
  [[ ! -e "$pruning" ]] && return 0
  return 3
}

# Removes only node_modules of a linked worktree idle for PRUNE_IDLE_S or more, with no process using
# it, no other folder linking into it, and no link inside it. Dry run changes nothing.
prune_deps_one() {
  local wt="$1" nm gd idle h state pruning rc sz sztag szdisp
  nm="$wt/node_modules"
  if (( ${EPOCHSECONDS:-$(date +%s)} - START_TS >= MAX_RUNTIME_S )); then
    echo_line "keep $nm (deps: adiada por tempo)"
    deferred=$((deferred+1))
    [[ -z "$CURSOR_NEXT" ]] && CURSOR_NEXT="$wt"
    return 0
  fi
  [[ -e "$nm" || -L "$nm" ]] || return 0
  if [[ ! -f "$wt/.git" ]]; then echo_line "keep $nm (deps: nao e worktree ligado)"; kept=$((kept+1)); return 0; fi
  if path_has_protected_component "$wt"; then verdict_keep "$wt" "protegida" 0 0 0; return 0; fi
  gd=$(run_timeout git -C "$wt" rev-parse --absolute-git-dir 2>/dev/null) || { verdict_keep "$wt" "git ilegivel" 0 0 0; return 0; }
  idle=$(( NOW - $(last_activity "$wt" "$gd") ))
  h=$(( idle / 3600 ))
  if (( idle < PRUNE_IDLE_S )); then echo_line "keep $nm (deps: parada ha ${h}h, minimo $(( PRUNE_IDLE_S / 3600 ))h)"; kept=$((kept+1)); return 0; fi
  refresh_cwd_probe force
  if [[ $CWD_PROBE_FAILED -eq 1 ]] || cwd_blocks "$wt"; then echo_line "keep $nm (deps: processo em uso ou sonda falhou)"; kept=$((kept+1)); return 0; fi
  if is_link_target "$nm"; then echo_line "keep $nm (deps: alvo de junction ou link em outra pasta)"; kept=$((kept+1)); return 0; fi
  state=$(probe_self "$nm")
  if [[ "$state" != clean ]]; then echo_line "keep $nm (deps: junction ou link, ou pasta ilegivel; nada seguido nem apagado)"; kept=$((kept+1)); return 0; fi
  read -r sz sztag < <(folder_bytes "$nm")
  szdisp=$(format_folder_size "$sz" "$sztag")
  if (( APPLY == 0 )); then
    if [[ "$sztag" == unknown ]]; then would_free_unknown=$((would_free_unknown + 1))
    else would_free=$((would_free + sz)); fi
    echo_line "would-prune-deps $nm (${h}h parada, $szdisp)"
    return 0
  fi
  pruning="$wt/node_modules.pruning-$$"
  rc=0
  retire_folder "$nm" "$pruning" || rc=$?
  case $rc in
    0)
      echo_line "prune-deps $nm (${h}h parada, $szdisp)"
      removed=$((removed+1))
      if [[ "$sztag" == unknown ]]; then freed_unknown=$((freed_unknown + 1))
      else freed=$((freed + sz)); fi
      ;;
    1) echo_line "keep $nm (deps: em uso, renomear falhou)"; kept=$((kept+1)) ;;
    4) echo_line "keep $nm (deps: processo em uso ou sonda falhou, antes de apagar)"; kept=$((kept+1)) ;;
    2) echo_line "keep $nm (deps: sonda apos renomear nao limpa; devolvido)"; kept=$((kept+1)) ;;
    *) echo_line "FAIL-prune-deps $pruning (sobra; a proxima execucao termina)"; failed=$((failed+1)) ;;
  esac
}

# Finishes leftovers of an interrupted rename-first run, with the same link and process checks.
finish_leftovers() {
  local wt="$1" lo name state
  shopt -s nullglob
  for lo in "$wt"/node_modules.pruning-*; do
    name=$(basename "$lo")
    [[ "$name" =~ ^node_modules\.pruning-[0-9]+$ ]] || continue
    if (( ${EPOCHSECONDS:-$(date +%s)} - START_TS >= MAX_RUNTIME_S )); then echo_line "keep $lo (adiada por tempo)"; deferred=$((deferred+1)); continue; fi
    refresh_cwd_probe force
    if [[ $CWD_PROBE_FAILED -eq 1 ]] || cwd_blocks "$wt"; then echo_line "keep $lo (sobra: processo em uso ou sonda falhou)"; kept=$((kept+1)); continue; fi
    if is_link_target "$lo"; then echo_line "keep $lo (sobra: alvo de junction ou link)"; kept=$((kept+1)); continue; fi
    state=$(probe_self "$lo")
    if [[ "$state" != clean ]]; then echo_line "keep $lo (sobra: junction ou link, ou pasta ilegivel)"; kept=$((kept+1)); continue; fi
    if (( APPLY == 0 )); then echo_line "would-finish-leftover $lo"; continue; fi
    chmod -R u+w "$lo" 2>/dev/null
    if ! delete_gate "$lo"; then echo_line "keep $lo (sobra: processo em uso ou sonda falhou, antes de apagar)"; kept=$((kept+1)); continue; fi
    rm -rf -- "$lo"
    if [[ ! -e "$lo" ]]; then echo_line "prune-deps-leftover $lo"; removed=$((removed+1))
    else echo_line "FAIL-prune-deps $lo (sobra)"; failed=$((failed+1)); fi
  done
  shopt -u nullglob
}

# Starts the run where the previous one stopped, so every folder is judged within a few nights.
load_cursor() {
  local want="" w i found=-1
  [[ -r "$CURSOR_FILE" ]] && want=$(head -n 1 "$CURSOR_FILE" | tr -d '\r')
  [[ -z "$want" ]] && return 0
  for i in "${!CANDIDATES[@]}"; do
    IFS='|' read -r w _ <<< "${CANDIDATES[$i]}"
    [[ "$w" == "$want" ]] && { found=$i; break; }
  done
  (( found > 0 )) || return 0
  CANDIDATES=("${CANDIDATES[@]:found}" "${CANDIDATES[@]:0:found}")
}

save_cursor() {
  mkdir -p "$(dirname "$CURSOR_FILE")" 2>/dev/null || return 0
  if [[ -n "$CURSOR_NEXT" ]]; then printf '%s\n' "$CURSOR_NEXT" > "$CURSOR_FILE"
  else : > "$CURSOR_FILE"; fi
}

if (( PRUNE_DEPS == 1 )); then
  if ! collect_link_targets "${ROOTS[@]}" "${CLONE_ROOTS[@]}" "${LINK_ROOTS[@]}"; then
    echo_line "aviso: nao foi possivel listar junctions e links sob as raizes; nada podado"
    print_summary prune-deps
    exit 0
  fi
  # The prune pass resumes with its own cursor, so two runs cover every folder.
  CURSOR_FILE="$CURSOR_FILE.prune"
  load_cursor
  for entry in "${CANDIDATES[@]}"; do
    IFS='|' read -r wt _ <<< "$entry"
    finish_leftovers "$wt"
    prune_deps_one "$wt"
  done
  if (( APPLY == 1 )) || [[ -n "$STATE_DIR" ]]; then save_cursor; fi
  print_summary prune-deps
  exit 0
fi

load_cursor

for child in "${NON_GIT_DIRS[@]}"; do
  echo_line "keep $child (sem git)"
  kept=$((kept+1))
done

for entry in "${CANDIDATES[@]}"; do
  IFS='|' read -r wt kind <<< "$entry"
  evaluate_one "$wt" "$kind"
done

if (( APPLY == 1 )) || [[ -n "$STATE_DIR" ]]; then save_cursor; fi
print_summary

if [[ -n "${NEXUS_KEY_FILE:-}" && -r "$NEXUS_KEY_FILE" && -n "${NEXUS_URL:-}" ]]; then
  key=$(tr -d '\n\r ' < "$NEXUS_KEY_FILE")
  detail=$(printf '%s\n' "${LINES[@]}" | grep -vE '^keep.*adiada' | head -80 | sed 's/\\/\\\\/g; s/"/\\"/g' | tr '\n' ';')
  freed_bytes_json=$freed
  reclaimable_bytes_json=$would_free
  if (( freed_unknown > 0 && freed == 0 )); then freed_bytes_json=null; fi
  if (( would_free_unknown > 0 && would_free == 0 )); then reclaimable_bytes_json=null; fi
  curl -sS -m 15 -X POST "${NEXUS_URL%/}/v1/events" -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
    -d "{\"eventType\":\"WORKTREE_REAPER_RUN\",\"taskId\":\"worktree-reaper\",\"payload\":{\"project\":\"zenkit\",\"host\":\"$HOST\",\"mode\":\"$mode\",\"removed\":$removed,\"archived\":$archived,\"kept\":$kept,\"failed\":$failed,\"candidates\":$candidates,\"deferred\":$deferred,\"freedBytes\":$freed_bytes_json,\"freedUnknown\":$freed_unknown,\"reclaimableBytes\":$reclaimable_bytes_json,\"reclaimableUnknown\":$would_free_unknown,\"durationS\":$(( $(date +%s) - START_TS )),\"detail\":\"$detail\"}}" \
    -o /dev/null -w 'nexus event http %{http_code}\n' || echo "nexus event falhou"
elif [[ -n "${NEXUS_KEY_FILE:-}" && -r "$NEXUS_KEY_FILE" ]]; then
  echo "nexus event pulado: NEXUS_URL não configurada"
fi
(( failed == 0 ))