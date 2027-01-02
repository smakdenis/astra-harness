#!/bin/bash
# Compatible with the Bash 3.2 included in macOS. Installation needs no Node.js.
set -euo pipefail

package="$(cd "$(dirname "$0")" && pwd -P)"
payload="$package/project"
ui="$package/ui/team-dots"
requested="$HOME/AI-Team-Lab"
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

usage() {
    echo 'Usage: bash ./Install-Team.sh [--target DIRECTORY] [--config-dir DIRECTORY] [--files-only]'
}

die() {
    printf 'Installation failed: %s\n' "$*" >&2
    exit 1
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --target)
            [ "$#" -ge 2 ] || die 'Missing --target directory.'
            requested="$2"
            shift 2 ;;
        --config-dir)
            [ "$#" -ge 2 ] || die 'Missing --config-dir directory.'
            config_dir="$2"
            shift 2 ;;
        --files-only) shift ;;
        --help|-h) usage; exit 0 ;;
        *) usage; die "Unknown option: $1" ;;
    esac
done

check_managed_path() {
    local root="$1" relative="$2" cursor i
    local parts=()
    [[ "$relative" =~ ^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$ ]] || return 1
    case "/$relative/" in */../*|*/./*) return 1 ;; esac
    IFS=/ read -r -a parts <<< "$relative"
    cursor="$root"
    for ((i=0; i<${#parts[@]}; i++)); do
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

finish() {
    local code=$? i destination
    trap - EXIT INT TERM
    set +e
    if [ "$code" -ne 0 ]; then
        for ((i=applied-1; i>=0; i--)); do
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
        rm -f "$staging/init.js"
        rmdir "$staging" 2>/dev/null || true
    fi
    exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Preserve another project's configuration by selecting a different directory.
target_conflicts() {
    local candidate="$1"
    if [ -L "$candidate" ]; then return 0; fi
    if [ ! -e "$candidate" ]; then return 1; fi
    if [ ! -d "$candidate" ]; then return 0; fi
    if [ -e "$candidate/opencode.json" ] || [ -L "$candidate/opencode.json" ]; then return 0; fi
    if [ -e "$candidate/opencode.jsonc" ] || [ -L "$candidate/opencode.jsonc" ]; then
        if [ ! -L "$candidate/opencode.jsonc" ] &&
            [ -f "$candidate/opencode.jsonc" ] &&
            cmp -s "$payload/opencode.jsonc" "$candidate/opencode.jsonc"; then
            return 1
        fi
        return 0
    fi
    (
        shopt -s dotglob nullglob
        for entry in "$candidate"/*; do exit 0; done
        exit 1
    )
}

[ -f "$package/project-files.txt" ] || die 'Missing project-files.txt.'
files=()
file_count=0
found_config=0
while IFS= read -r relative || [ -n "$relative" ]; do
    relative="${relative%$'\r'}"
    [ -n "$relative" ] || continue
    check_managed_path "$payload" "$relative" || die "Invalid package path: $relative"
    [ -f "$payload/$relative" ] || die "Missing package file: $relative"
    files[$file_count]="$relative"
    file_count=$((file_count+1))
    [ "$relative" != 'opencode.jsonc' ] || found_config=1
done < "$package/project-files.txt"
[ "$file_count" -ge 7 ] && [ "$found_config" -eq 1 ] || die 'Invalid package file list.'
for relative in init.template.js plugin.toml icons/mark.svg; do
    check_managed_path "$ui" "$relative" || die "Invalid Dots package path: $relative"
    [ -f "$ui/$relative" ] || die "Missing Dots package file: $relative"
done

[ -n "$requested" ] && [ -n "$config_dir" ] || die 'Choose project and configuration directories.'
case "$requested" in /*) ;; *) requested="$(pwd -P)/$requested" ;; esac
while [[ "$requested" == */ && "$requested" != / ]]; do requested="${requested%/}"; done
leaf="$(basename "$requested")"
case "$leaf" in .|..|/) die 'Choose a project directory.' ;; esac
mkdir -p "$(dirname "$requested")"
parent="$(cd "$(dirname "$requested")" && pwd -P)"
requested="${parent%/}/$leaf"
[[ ! "$requested" =~ [[:cntrl:]] ]] || die 'Control characters in the project path are unsupported.'
target="$requested"
suffix=2
while target_conflicts "$target"; do
    target="$requested-$suffix"
    suffix=$((suffix+1))
done
if [ "$target" != "$requested" ]; then printf 'Existing project preserved. Using: %s\n' "$target"; fi
case "$target" in "$package"|"$package"/*) die 'Choose a directory outside the extracted package.' ;; esac
mkdir -p "$target"
target="$(cd "$target" && pwd -P)"

mkdir -p "$config_dir"
config_root="$(cd "$config_dir" && pwd -P)"
staging="$(mktemp -d "${TMPDIR:-/tmp}/ai-team-install.XXXXXX")"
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
[ "$substitutions" -eq 1 ] || die 'Unexpected Dots project-path placeholder.'

plan_change() {
    local source="$1" root="$2" relative="$3" backup_name="$4" destination
    check_managed_path "$root" "$relative" || die "A link or incompatible item occupies $root/$relative"
    destination="$root/$relative"
    if [ -f "$destination" ] && cmp -s "$source" "$destination"; then return; fi
    sources[$count]="$source"
    roots[$count]="$root"
    relatives[$count]="$relative"
    destinations[$count]="$destination"
    backup_names[$count]="$backup_name"
    if [ -f "$destination" ]; then existed[$count]=1; else existed[$count]=0; fi
    count=$((count+1))
}

for ((j=0; j<file_count; j++)); do
    relative="${files[$j]}"
    plan_change "$payload/$relative" "$target" "$relative" "project/$relative"
done
for relative in plugin.toml icons/mark.svg init.js; do
    source="$ui/$relative"
    [ "$relative" != 'init.js' ] || source="$staging/init.js"
    plan_change "$source" "$config_root" "plugins/team-dots/$relative" "dots/$relative"
done

# Verify all backups before the first replacement.
for ((i=0; i<count; i++)); do
    [ "${existed[$i]}" -eq 1 ] || continue
    if [ -z "$backup" ]; then
        backup="$(mktemp -d "$target-backup-$(date +%Y%m%d-%H%M%S)-XXXXXX")"
    fi
    backup_file="$backup/${backup_names[$i]}"
    mkdir -p "$(dirname "$backup_file")"
    cp -p "${destinations[$i]}" "$backup_file"
    cmp -s "${destinations[$i]}" "$backup_file" || die "Backup verification failed: ${relatives[$i]}"
done
if [ -n "$backup" ]; then
    printf 'Project: %s\nDots: %s\n' "$target" "$config_root/plugins/team-dots" > "$backup/locations.txt"
    printf 'Previous managed files saved in: %s\n' "$backup"
fi

for ((i=0; i<count; i++)); do
    destination="${destinations[$i]}"
    check_managed_path "${roots[$i]}" "${relatives[$i]}" || die "Destination changed: $destination"
    if [ "${existed[$i]}" -eq 1 ]; then
        cmp -s "$destination" "$backup/${backup_names[$i]}" || die "File changed during installation: $destination"
    elif [ -e "$destination" ]; then
        die "New destination occupied during installation: $destination"
    fi
    mkdir -p "$(dirname "$destination")"
    applied=$((i+1))
    cp "${sources[$i]}" "$destination"
    cmp -s "${sources[$i]}" "$destination" || die "Installation verification failed: $destination"
done

printf 'TEAM_PROJECT=%s\nDOTS_DIRECTORY=%s\nFiles updated: %s\n' "$target" "$config_root/plugins/team-dots" "$count"
echo 'Open TEAM_PROJECT in OpenCode Desktop after checking compatibility with OpenCode 2.6.7.'
echo 'Restart OpenCode Desktop and open a new chat in TEAM_PROJECT with astra-auto (astra-auto/auto).'
echo 'Use your own existing accounts or /connect. See AI-Team-Guide.md.'
