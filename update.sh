#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd -P)"
[ "$(git -C "$root" remote get-url origin)" = 'https://github.com/smakdenis/astra-harness.git' ] || { echo 'Unexpected source repository.' >&2; exit 1; }
[ -z "$(git -C "$root" status --porcelain)" ] || { echo 'Save or commit source changes before updating.' >&2; exit 1; }
[ "$(git -C "$root" branch --show-current)" = main ] || { echo 'Switch the source checkout to main.' >&2; exit 1; }
git -C "$root" pull --ff-only origin main
exec bash "$root/install.sh" "$@"
