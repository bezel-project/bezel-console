#!/usr/bin/env bash
# The application form: checks app/ and builds the package, out/<id>-<version>.yoke, which `yoke app install`
# takes on a workstation or a laboratory host.
#
# Usage: scripts/package.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app="$root/app"
out="$root/out"

"$root/scripts/plugins.sh" > /dev/null
"$root/scripts/front.sh" > /dev/null
yoke-compose check --dir "$app"
mkdir -p "$out"
yoke-compose build --dir "$app" --out "$out"
