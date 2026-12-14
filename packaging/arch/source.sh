#!/usr/bin/env bash
# Create a self-contained local PKGBUILD directory from the checked-out source.
# Usage: bash packaging/arch/source.sh [empty-output-directory] [project-directory]
set -euo pipefail
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd -- "${2:-$here/../..}" && pwd -P)
out=${1:-"$root/build/arch"}
if [[ -e $out && ( ! -d $out || -n $(ls -A -- "$out") ) ]]; then
  printf 'Pass a new, empty output directory, not %s.\n' "$out" >&2
  exit 2
fi
mkdir -p -- "$out"
out=$(cd -- "$out" && pwd -P)
cd "$root"
get_ver() { awk -F '"' '/^version[[:space:]]*=/ {print $2;exit}' "$1"; }
version=$(get_ver src-tauri/Cargo.toml)
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || $version != "$(get_ver transfer-core/Cargo.toml)" ]]; then
  printf 'Expected matching release versions in the GUI and transfer engine.\n' >&2
  exit 2
fi
name=fluxdesk-$version
# Only files actually used by the build and tests; never package build trees,
# user profiles, local overrides, private credentials, or generated schemas.
inputs=(src-tauri/{Cargo.toml,Cargo.lock,build.rs,tauri.conf.json,tauri.linux.conf.json}
        src-tauri/{capabilities,icons,permissions,src}
        transfer-core/{Cargo.toml,Cargo.lock,examples,src,tests} ui LICENSE)
for item in "${inputs[@]}"; do
  [[ -e "$item" ]] || { printf 'Missing input: %s\n' "$item" >&2; exit 2; }
done
find "${inputs[@]}" -type f \
  ! -path '*/.*' ! -path '*/node_modules/*' ! -path '*/target/*' \
  ! -path '*/__pycache__/*' ! -name '*~' ! -name '*.bak' ! -name '*.log' -print0 \
  | LC_ALL=C sort -z \
  | tar --format=gnu --null --no-recursion --owner=0 --group=0 --numeric-owner \
      --mode=0644 --mtime="@${SOURCE_DATE_EPOCH:-0}" --transform="s,^,$name/," -c -T - \
  | gzip -n -9 > "$out/$name.tar.gz"
install -m644 "$here/fluxdesk.desktop" "$here/NOTICE" "$out/"
cd "$out"
checksum() { sha256sum -- "$1" | cut -d ' ' -f1; }
sed -e "s/@VERSION@/$version/g" -e "s/@SOURCE_SHA256@/$(checksum "$name.tar.gz")/g" \
    -e "s/@DESKTOP_SHA256@/$(checksum fluxdesk.desktop)/g" \
    -e "s/@NOTICE_SHA256@/$(checksum NOTICE)/g" "$here/PKGBUILD.in" > PKGBUILD
bash -n PKGBUILD
printf 'Next, as your normal user on Arch Linux:\n  cd %q && makepkg -si\n' "$out"
