#!/usr/bin/env bash
# Grants each Plugin of a running instance every capability its Manifest declares, as an operator does, and
# restarts the Plugin so that it starts with them. Without grants the Core withholds every question,
# command and stream (`scope.withheld`).
#
# For development: the console's pages need the Plugins' questions and streams, and an instance started by
# `yoke app run` has granted nothing. The commands are granted too (restart, power off, users, mounts...):
# what they can do is still bounded by what the account running the instance may do.
#
# Usage: scripts/grant.sh <instance>        e.g. scripts/grant.sh console-1
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app="$root/app"
instance="${1:?usage: scripts/grant.sh <instance>}"

while read -r id unit; do
  while read -r cap; do
    yoke plugin grant "$id" "$cap" --instance "$instance" > /dev/null
  done < <(sed -n 's/^  - name: //p' "$app/manifests/$id.yaml")
  yoke unit restart "$unit" --instance "$instance" > /dev/null
done < <(awk '$1 == "-" && $2 == "id:" {id=$3} $1 == "unit:" {print id, $2}' "$app/plugins.yaml")
echo "grant.sh: every capability granted in $instance"
