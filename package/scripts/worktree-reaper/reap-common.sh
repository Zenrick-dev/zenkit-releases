# Shared helpers for reap.sh and test.sh (DEM-ZNK-FEA-364).
# shellcheck shell=bash

# Set once per process: 1 on Git Bash/MSYS/Cygwin (cygpath needed), else 0. Avoids a uname fork per path.
if [[ -z "${IS_MSYS_HOST:-}" ]]; then
  case "$(uname -s 2>/dev/null)" in
    MINGW*|MSYS*|CYGWIN*) IS_MSYS_HOST=1 ;;
    *) IS_MSYS_HOST=0 ;;
  esac
fi

# Lowercase unix path for cwd compare (msys: accepts Win or Unix input).
light_cwd_path() {
  local p="$1"
  [[ -z "$p" ]] && { echo ""; return 1; }
  if [[ "$IS_MSYS_HOST" == 1 ]]; then
    p=$(cygpath -u "$p" 2>/dev/null) || p="$1"
  fi
  p=$(echo "$p" | tr '[:upper:]' '[:lower:]')
  strip_path_slashes "$p"
}

# Batch form for many paths on stdin (one cygpath call, no fork per line). Output: one normalized path per line.
light_cwd_paths_batch() {
  local out
  if [[ "$IS_MSYS_HOST" == 1 ]]; then
    out=$(cygpath -u -f - 2>/dev/null) || out=$(cat)
  else
    out=$(cat)
  fi
  printf '%s\n' "$out" | tr -d '\r' | tr '[:upper:]' '[:lower:]' | sed -E 's#(.)/+$#\1#'
}

canonical_unix_path() {
  local p="$1"
  [[ -z "$p" ]] && { echo ""; return 1; }
  case "$(uname -s 2>/dev/null)" in
    MINGW*|MSYS*|CYGWIN*)
      p=$(cygpath -u "$p" 2>/dev/null) || p="$1"
      if [[ -e "$p" ]]; then
        p=$(cygpath -u -a "$p" 2>/dev/null) || p=$(realpath "$p" 2>/dev/null) || true
      fi
      ;;
  esac
  p=$(echo "$p" | tr '[:upper:]' '[:lower:]')
  strip_path_slashes "$p"
}

normalize_path_for_cwd() {
  light_cwd_path "$1"
}

# Strip trailing slashes; keep "/" alone.
strip_path_slashes() {
  local p="${1:-}"
  p="${p%/}"
  [[ -z "$p" ]] && p="/"
  echo "$p"
}

# Extract owner/repo from a GitHub remote URL, or empty.
github_repo_from_url() {
  local url="$1" repo
  [[ -z "$url" || "$url" != *github.com* ]] && return 1
  case "$url" in
    *github.com/*) repo=${url#*github.com/} ;;
    *github.com:*) repo=${url#*github.com:} ;;
    *) return 1 ;;
  esac
  repo=${repo#/}
  repo=${repo%.git}
  repo=${repo%/}
  [[ -z "$repo" || "$repo" != */* ]] && return 1
  echo "$repo"
}