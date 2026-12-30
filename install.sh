#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd -P)"
project="$HOME/AI-Team-Lab"
local_model=plan
config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
runtime="$(command -v node || command -v bun || true)"
[ -n "$runtime" ] || { echo "Install Node.js LTS or Bun before installing Astral Harness." >&2; exit 1; }
while [ "$#" -gt 0 ]; do
    case "$1" in
        --project) [ "$#" -ge 2 ] || exit 2; project="$2"; shift 2 ;;
        --config-dir) [ "$#" -ge 2 ] || exit 2; config_dir="$2"; shift 2 ;;
        --local-model) [ "$#" -ge 2 ] || exit 2; local_model="$2"; shift 2 ;;
        *) echo 'Usage: bash install.sh [--project PATH] [--config-dir PATH] [--local-model plan|auto|ID]' >&2; exit 2 ;;
    esac
done
[ -n "$project" ] && [ -n "$config_dir" ] || { echo 'Choose project and configuration directories.' >&2; exit 1; }
"$runtime" "$root/tools/safe-update.cjs" --install "$project" 0 "$config_dir"
"$runtime" "$root/package/install-transaction.cjs" --install "$project" "$config_dir" "$local_model"
printf 'Astral Harness %s installed\n' "$(cat "$root/VERSION")"
"$runtime" "$root/package/project/.opencode/helpers/local.cjs" install "$local_model" || {
    echo 'Astral Harness installed. The separate local model step failed.' >&2
    exit 1
}
echo 'Open TEAM_PROJECT in OpenCode. Reload configuration when current tasks finish.'
