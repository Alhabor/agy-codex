#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cospan_entry="$REPO_ROOT/bin/cospan.mjs"

node "$cospan_entry" install --host agy --targets codex --restricted --with-agy-rule "$@"

if [[ "${COSPAN_SKIP_BIN_SYMLINK:-}" != 1 ]]; then
  bin_dir="$HOME/.local/bin"
  bin_path="$bin_dir/cospan"
  mkdir -p "$bin_dir"

  if [[ -L "$bin_path" || ! -e "$bin_path" ]]; then
    [[ -x "$cospan_entry" ]] || chmod +x "$cospan_entry"
    ln -sfn "$cospan_entry" "$bin_path"
  else
    printf 'Warning: keeping existing file at %s\n' "$bin_path" >&2
  fi
fi

printf 'Reload or restart Antigravity to load the updated plugin, rule, and sidebar.\n' >&2
