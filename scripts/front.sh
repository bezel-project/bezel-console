#!/usr/bin/env bash
# Builds what Bezel itself is made of, beside the Plugins: the front (front/) into
# app/components/interfaces/front, and the site (web/) into app/components/web, where the front finds it.
#
# Usage: scripts/front.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app="$root/app"

cargo build --release --locked --manifest-path "$root/front/Cargo.toml"
install -D -m 0755 "$root/front/target/release/bezel-front" "$app/components/interfaces/front"

( cd "$root/web" && npm ci --no-audit --no-fund && npm run build )

# The descriptor names each executable by its digest: the front's changes with every build.
digest="sha256:$(sha256sum "$app/components/interfaces/front" | cut -d' ' -f1)"
yoke-compose set units.front.digest "$digest" --dir "$app" > /dev/null
