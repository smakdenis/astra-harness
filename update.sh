#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd -P)"
[ "$(git -C "$root" remote get-url origin)" = 'https://github.com/smakdenis/astra-harness.git' ] || { echo 'Unexpected source repository.' >&2; exit 1; }
[ -z "$(git -C "$root" status --porcelain)" ] || { echo 'Save or commit source changes before updating.' >&2; exit 1; }
branch="$(git -C "$root" branch --show-current)"
case "$branch" in
    main|feature/astra-harness-2.0) ;;
    *) echo 'Use main or feature/astra-harness-2.0.' >&2; exit 1 ;;
esac
git -C "$root" pull --ff-only origin "$branch"
exec bash "$root/install.sh" "$@"
