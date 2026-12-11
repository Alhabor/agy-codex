#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
default_flow=1
for arg in "$@"; do
  case "$arg" in
    --targets|--targets=*|--host|--host=*|--no-codex-cli|--with-agy-rule|--config|--config=*)
      exec node "$REPO_ROOT/bin/cospan.mjs" install --host agy --restricted --with-agy-rule "$@"
      ;;
    --with-flow|--no-flow) default_flow=0 ;;
  esac
done
if [[ "${COSPAN_SKIP_BIN_SYMLINK:-}" == 1 ]]; then
  set -- --no-bin-link "$@"
fi
if [[ "$default_flow" == 1 ]]; then
  set -- --with-flow "$@"
fi
exec node "$REPO_ROOT/bin/agy-codex.mjs" install "$@"
