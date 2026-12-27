#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")" && pwd -P)"
project="$HOME/AI-Team-Lab"
local_model=plan
config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
runtime="$(command -v node || command -v bun || true)"
[ -n "$runtime" ] || { echo "Install Node.js LTS or Bun before installing Astra Harness." >&2; exit 1; }
while [ "$#" -gt 0 ]; do
    case "$1" in
        --project) [ "$#" -ge 2 ] || exit 2; project="$2"; shift 2 ;;
        --config-dir) [ "$#" -ge 2 ] || exit 2; config_dir="$2"; shift 2 ;;
        --local-model) [ "$#" -ge 2 ] || exit 2; local_model="$2"; shift 2 ;;
        *) echo 'Usage: bash install.sh [--project PATH] [--config-dir PATH] [--local-model plan|auto|ID]' >&2; exit 2 ;;
    esac
done
[ ! -L "$project" ] || { echo 'Choose a normal project directory.' >&2; exit 1; }
"$runtime" "$root/package/global-team.cjs" "$config_dir" "$project" --check
"$runtime" "$root/tools/safe-update.cjs" --install "$project" 0 "$config_dir"
args=(--files-only)
[ -z "$config_dir" ] || args+=(--config-dir "$config_dir")
if [ -e "$project/opencode.json" ] || [ -e "$project/opencode.jsonc" ]; then
    bash "$root/package/Migrate-Team.sh" --project "$project" "${args[@]}"
else
    if [ -e "$project" ]; then
        [ -d "$project" ] || exit 1
        [ -z "$(ls -A "$project")" ] || { echo 'This directory contains other files. Specify --project.' >&2; exit 1; }
    fi
    bash "$root/package/Install-Team.sh" --target "$project" "${args[@]}"
fi
"$runtime" "$root/package/global-team.cjs" "$config_dir" "$project"
"$runtime" "$project/.opencode/helpers/local.cjs" install "$local_model"
printf 'Astra Harness %s\n' "$(cat "$root/VERSION")"
echo 'Open TEAM_PROJECT in OpenCode. Reload configuration when current tasks finish.'
