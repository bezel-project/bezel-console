#!/usr/bin/env bash
# The service form: the same application, laid out as a device's files, under out/service/. An image's recipe
# or a distribution's package installs that tree as it is:
#
#   etc/yoke/deployments/bezel-console.yaml  the composition document, written with the composer's verbs
#   etc/yoke/deployment.yaml                 the link saying it is the composition in force
#   etc/yoke/plugins.d/<plugin>/manifest.yaml
#   usr/lib/yoke/plugins/<plugin>            each Plugin's executable, found by the Core from its identity
#
# The composition is derived from app/: app/yoke.yaml stays the one description of Bezel, and nothing here is
# typed by hand. A unit's arguments and bindings are not carried yet; none of Bezel's units has any.
#
# Not carried yet either: the front (the interface unit) and its channel `web`. The service form's place
# for an interface unit and its pages is still to be settled, so the tree this writes has no web interface.
#
# Usage: scripts/service.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app="$root/app"
tree="$root/out/service"

"$root/scripts/plugins.sh" > /dev/null
yoke-compose check --dir "$app" > /dev/null

if grep -qE '^    (args|bind):' "$app/yoke.yaml"; then
  echo "service.sh: a unit in app/yoke.yaml has arguments or bindings, which this script does not carry yet" >&2
  exit 1
fi

rm -rf "$tree"
mkdir -p "$tree/etc/yoke/deployments" "$tree/usr/lib/yoke/plugins"
composition="$tree/etc/yoke/deployments/bezel-console.yaml"
: > "$composition"

while read -r id unit; do
  install -D -m 0644 "$app/manifests/$id.yaml" "$tree/etc/yoke/plugins.d/$id/manifest.yaml"
  install -D -m 0755 "$app/components/plugins/$unit" "$tree/usr/lib/yoke/plugins/$id"
  yoke-compose add unit "$unit" --kind plugin --plugin "$id" \
    --file "$composition" --manifests "$tree/etc/yoke/plugins.d" > /dev/null
done < <(awk '$1 == "-" && $2 == "id:" {id=$3} $1 == "unit:" {print id, $2}' "$app/plugins.yaml")

ln -s deployments/bezel-console.yaml "$tree/etc/yoke/deployment.yaml"
echo "wrote $tree (the Plugins only: the front and the channel web are not carried yet)"
