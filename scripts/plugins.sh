#!/usr/bin/env bash
# Builds every Plugin recorded in app/plugins.yaml whose executable is missing, from the tag recorded there.
# What is built is not committed: the record (source, tag, commit, digest) is.
#
# Usage: scripts/plugins.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app="$root/app"

while read -r id tag; do
  unit="$(awk -v id="$id" '$1 == "-" && $3 == id {on=1} on && $1 == "unit:" {print $2; exit}' "$app/plugins.yaml")"
  if [[ ! -x "$app/components/plugins/$unit" ]]; then
    echo "building $id at $tag" >&2
    yoke-compose update plugin "$id" --to "$tag" --yes --dir "$app" > /dev/null
  fi
done < <(awk '$1 == "-" && $2 == "id:" {id=$3} $1 == "tag:" {print id, $2}' "$app/plugins.yaml")

yoke-compose plugins --dir "$app"
