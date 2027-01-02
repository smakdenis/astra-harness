#!/bin/bash
# In-place migration for OpenCode Desktop 2.6.3, compatible with macOS Bash 3.2.
set -euo pipefail
package="$(cd "$(dirname "$0")" && pwd -P)"
payload="$package/project"
ui="$package/ui/team-dots"
project="$HOME/AI-Team-Lab"
config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
backup=""
staging=""
count=0
applied=0
sources=()
destinations=()
roots=()
relatives=()
backup_names=()
existed=()
umask 077

die(){ printf 'Migration failed: %s\n' "$*" >&2; exit 1; }
while [ "$#" -gt 0 ]; do
    case "$1" in
      --project|--target) [ "$#" -ge 2 ] || die 'Missing project directory'; project="$2"; shift 2 ;;
      --config-dir) [ "$#" -ge 2 ] || die 'Missing config directory'; config_dir="$2"; shift 2 ;;
      --files-only) shift ;;
      --help|-h) echo 'bash ./Migrate-Team.sh --project EXISTING_PROJECT [--config-dir OPENCODE_CONFIG]'; exit 0 ;;
      *) die "Unknown option: $1" ;;
    esac
done
[ -d "$project" ] && [ ! -L "$project" ] || die 'Choose the existing AI-Team project directory.'
target="$(cd "$project" && pwd -P)"
[[ ! "$target" =~ [[:cntrl:]] ]] || die 'Control characters in the project path are unsupported.'
case "$target" in "$package"|"$package"/*) die 'Choose the installed project, not the extracted package.' ;; esac

check_managed_path(){
    local root="$1" relative="$2" cursor i
    local parts=()
    [[ "$relative" =~ ^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$ ]] || return 1
    case "/$relative/" in */../*|*/./*) return 1 ;; esac
    IFS=/ read -r -a parts <<< "$relative"
    cursor="$root"
    for ((i=0;i<${#parts[@]};i++)); do
        cursor="$cursor/${parts[$i]}"
        [ ! -L "$cursor" ] || return 1
        [ -e "$cursor" ] || continue
        if [ "$i" -lt "$(( ${#parts[@]} - 1 ))" ]; then
            [ -d "$cursor" ] || return 1
        else
            [ -f "$cursor" ] || return 1
        fi
    done
    return 0
}

finish(){
    local code=$? i destination name
    trap - EXIT INT TERM
    set +e
    if [ "$code" -ne 0 ]; then
        for ((i=applied-1;i>=0;i--)); do
            destination="${destinations[$i]}"
            if ! check_managed_path "${roots[$i]}" "${relatives[$i]}"; then
                printf 'Restore manually: %s\n' "$destination" >&2
                continue
            fi
            if [ "${existed[$i]}" -eq 1 ]; then
                cp -p "$backup/${backup_names[$i]}" "$destination" ||
                    printf 'Restore manually: %s\n' "$destination" >&2
            elif [ -f "$destination" ]; then
                rm -f "$destination"
            fi
        done
        [ -z "$backup" ] || printf 'Backup: %s\n' "$backup" >&2
    fi
    if [ -n "$staging" ]; then
        for name in init.js original-opencode.json original-opencode.jsonc merged-opencode.json merged-opencode.jsonc; do
            rm -f "$staging/$name"
        done
        rmdir "$staging" 2>/dev/null || true
    fi
    exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

files=(
  .opencode/plugins/astra-auto/arena.ts
  .opencode/plugins/astra-auto/arena-plan.ts
  .opencode/plugins/astra-auto/core.ts
  .opencode/plugins/astra-auto/parallel.ts
  .opencode/plugins/astra-auto/selftest.ts
  .opencode/plugins/astra-auto/catalog.ts
  .opencode/plugins/astra-auto/research.ts
  .opencode/plugins/astra-auto/code-only.ts
  .opencode/plugins/astra-auto/reconcile.ts
  .opencode/plugins/astra-auto/map-cases.ts
  .opencode/plugins/astra-auto/bounded-review.ts
  .opencode/plugins/astra-auto/quality.ts
  .opencode/plugins/astra-auto/skills.ts
  .opencode/plugins/astra-auto/program.ts
  .opencode/plugins/astra-auto/project-notes.ts
  .opencode/plugins/astra-auto/review-depth.ts
  .opencode/plugins/astra-auto/layout.ts
  .opencode/plugins/astra-auto/viewport.ts
  .opencode/plugins/astra-auto/pro-review.ts
  .opencode/plugins/astra-auto/js-cases.ts
  .opencode/plugins/astra-auto/creative.ts
  .opencode/plugins/astra-auto/artifacts.ts
  .opencode/plugins/astra-auto/delivery.ts
  .opencode/plugins/astra-auto/render.py
  .opencode/plugins/astra-auto/latent.py
  .opencode/plugins/astra-auto/xlsx.ts
  .opencode/plugins/astra-auto/xlsx.py
  .opencode/plugins/astra-auto/deterministic.ts
  .opencode/plugins/astra-auto/index.ts
  .opencode/plugins/astra-images/index.ts
  .opencode/plugins/lead-context/index.ts
  .opencode/plugins/vercel-token-pass/index.ts
  .opencode/plugins/team-memory/history.ts
  .opencode/plugins/team-memory/index.ts
  .opencode/plugins/team-quota/policy.ts
  .opencode/plugins/team-quota/index.ts
  .opencode/helpers/scene.cjs
  .opencode/helpers/hardware.cjs
  .opencode/helpers/benchmark.cjs
  .opencode/helpers/local.cjs
  .opencode/helpers/worker.cjs
  .opencode/helpers/code-context.cjs
  .opencode/helpers/layout.cjs
  .opencode/helpers/compare-astra.py
  AI-Team-Guide.md
  Test-Advanced.txt
  Test-Vercel.txt
)
for relative in "${files[@]}"; do
    check_managed_path "$payload" "$relative" && [ -f "$payload/$relative" ] || die "Missing or invalid package file $relative"
done
for relative in init.template.js plugin.toml icons/mark.svg; do
    check_managed_path "$ui" "$relative" && [ -f "$ui/$relative" ] || die "Missing Dots package file $relative"
done
[ -f "$package/config-latest.jsonc" ] && [ -f "$package/merge-team-config.js" ] || die 'Missing migration engine.'
staging="$(mktemp -d "${TMPDIR:-/tmp}/ai-team-migrate.XXXXXX")"

merge_config(){
    if command -v node >/dev/null 2>&1; then
        node "$package/merge-team-config.js" "$1" "$package/config-latest.jsonc" "$2"
    elif command -v bun >/dev/null 2>&1; then
        bun "$package/merge-team-config.js" "$1" "$package/config-latest.jsonc" "$2"
    elif [ -x /usr/bin/osascript ]; then
        /usr/bin/osascript -l JavaScript "$package/merge-team-config.js" "$1" "$package/config-latest.jsonc" "$2"
    else
        die 'No JavaScript interpreter available. Use a local Node.js, Bun, or the macOS osascript fallback.'
    fi
}
configs=()
config_count=0
for name in opencode.json opencode.jsonc; do
    [ -e "$target/$name" ] || [ -L "$target/$name" ] || continue
    check_managed_path "$target" "$name" || die "Invalid existing config $name"
    cp -p "$target/$name" "$staging/original-$name"
    printf 'Checking %s\n' "$name"
    merge_config "$staging/original-$name" "$staging/merged-$name"
    if [ -f "$staging/merged-$name" ]; then
        configs[$config_count]="$name"
        config_count=$((config_count+1))
    fi
done
[ "$config_count" -gt 0 ] || die 'The existing project has no team-lead in opencode.json or opencode.jsonc.'

mkdir -p "$config_dir"
config_root="$(cd "$config_dir" && pwd -P)"
escaped="${target//\\/\\\\}"
escaped="${escaped//\"/\\\"}"
substitutions=0
while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    if [ "$line" = '  const dir = "__AI_TEAM_PROJECT_DIR__"' ]; then
        printf '  const dir = "%s"\n' "$escaped"
        substitutions=$((substitutions+1))
    else
        printf '%s\n' "$line"
    fi
done < "$ui/init.template.js" > "$staging/init.js"
[ "$substitutions" -eq 1 ] || die 'Unexpected Dots path placeholder.'

plan_change(){
    local source="$1" root="$2" relative="$3" backup_name="$4" destination
    check_managed_path "$root" "$relative" || die "Invalid managed path: $root/$relative"
    destination="$root/$relative"
    if [ -z "$source" ]; then
        [ -f "$destination" ] || return 0
    elif [ -f "$destination" ] && cmp -s "$source" "$destination"; then return
    fi
    sources[$count]="$source"
    roots[$count]="$root"
    relatives[$count]="$relative"
    destinations[$count]="$destination"
    backup_names[$count]="$backup_name"
    if [ -f "$destination" ]; then existed[$count]=1; else existed[$count]=0; fi
    count=$((count+1))
}
for relative in "${files[@]}"; do
    # Preserve a previous installation's local seed observations.
    if [ "$relative" = .opencode/plugins/team-memory/history.ts ] && [ -f "$target/$relative" ]; then continue; fi
    plan_change "$payload/$relative" "$target" "$relative" "project/$relative"
done
obsolete=.opencode/plugins/zidos-compat/index.ts
plan_change "" "$target" "$obsolete" "project/$obsolete"
for relative in "${configs[@]}"; do
    cmp -s "$target/$relative" "$staging/original-$relative" || die "Configuration changed during migration: $relative"
    plan_change "$staging/merged-$relative" "$target" "$relative" "project/$relative"
done
for relative in plugin.toml icons/mark.svg init.js; do
    source="$ui/$relative"
    [ "$relative" != init.js ] || source="$staging/init.js"
    plan_change "$source" "$config_root" "plugins/team-dots/$relative" "dots/$relative"
done

# Verify backups of all replaced files before any write.
for ((i=0;i<count;i++)); do
    [ "${existed[$i]}" -eq 1 ] || continue
    if [ -z "$backup" ]; then backup="$(mktemp -d "$target-migration-backup-$(date +%Y%m%d-%H%M%S)-XXXXXX")"; fi
    old="$backup/${backup_names[$i]}"
    mkdir -p "$(dirname "$old")"
    cp -p "${destinations[$i]}" "$old"
    cmp -s "${destinations[$i]}" "$old" || die 'Backup verification failed'
done
if [ -n "$backup" ]; then
    printf 'Project: %s\nDots: %s\n' "$target" "$config_root/plugins/team-dots" > "$backup/locations.txt"
    printf 'BACKUP=%s\n' "$backup"
fi
for relative in "${configs[@]}"; do
    cmp -s "$target/$relative" "$staging/original-$relative" || die "Configuration changed before replacement: $relative"
done
for ((i=0;i<count;i++)); do
    destination="${destinations[$i]}"
    check_managed_path "${roots[$i]}" "${relatives[$i]}" || die "Destination changed: $destination"
    if [ "${existed[$i]}" -eq 1 ]; then
        cmp -s "$destination" "$backup/${backup_names[$i]}" || die "File changed during migration: $destination"
    elif [ -e "$destination" ]; then die "Destination occupied: $destination"; fi
    mkdir -p "$(dirname "$destination")"
    applied=$((i+1))
    if [ -n "${sources[$i]}" ]; then
        cp "${sources[$i]}" "$destination"
        cmp -s "${sources[$i]}" "$destination" || die "Copy verification failed: $destination"
    else
        rm -f "$destination"
        [ ! -e "$destination" ] || die "Removal failed: $destination"
    fi
done
printf 'TEAM_PROJECT=%s\nDOTS_DIRECTORY=%s\nUpdated files: %s\n' "$target" "$config_root/plugins/team-dots" "$count"
echo 'Migration completed in the original project. When work is idle, reload/restart OpenCode Desktop.'
echo 'To use Auto in a new chat, select astra-auto (astra-auto/auto). Set ASTRA_ENABLE_AUTO=1 during installation to switch the original team-lead project preset.'
