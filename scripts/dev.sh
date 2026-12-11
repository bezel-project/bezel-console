#!/usr/bin/env bash
# Develops the site against the running application, with one origin as on a device:
#
#   - an ephemeral instance of app/, as `yoke app run` starts it, with every capability granted
#     (scripts/grant.sh); its own front serves the built pages on http://127.0.0.1:9080 and signs in
#     against the host's /etc/pam.d/yoke;
#   - `vite` on :5173, with hot reload;
#   - a second front on $DEV_LISTEN that forwards /v1 to the same channel (it admits several clients),
#     the pages to `vite`, and signs in against dev/pam.d: admin/admin.
#
# Run scripts/front.sh once first. Usage: scripts/dev.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app="$root/app"
DEV_LISTEN=${DEV_LISTEN:-127.0.0.1:9081}

pids=()
log="$(mktemp)"
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; rm -f "$log"; }
trap cleanup INT TERM EXIT

yoke app run --from "$app" > "$log" 2>&1 & run=$!; pids+=("$run")
tail -f "$log" --pid "$run" & pids+=($!)

# The channel's socket is what the Core handed the front it launched.
front=""
for _ in $(seq 100); do
  front="$(pgrep -f -x "$app/components/interfaces/front" | head -1 || true)"
  [[ -n "$front" ]] && break
  sleep 0.1
done
[[ -n "$front" ]] || { echo "dev.sh: the application's front is not running" >&2; exit 1; }
socket="$(tr '\0' '\n' < "/proc/$front/environ" | sed -n 's/^YOKE_SOCKET=//p')"
instance="$(awk 'NR == 1 {print $1}' "$log")"
"$root/scripts/grant.sh" "$instance"

( cd "$root/web" && exec npx vite ) & pids+=($!)
# Started by hand, this front has no Core beside it: yoke-auth is named.
YOKE_SOCKET="$socket" "$app/components/interfaces/front" --listen "$DEV_LISTEN" --upstream 127.0.0.1:5173 \
  --auth "$(command -v yoke-auth)" --auth-stacks "$root/dev/pam.d" & pids+=($!)
echo "dev.sh: develop on http://$DEV_LISTEN (admin/admin); the built pages are on http://127.0.0.1:9080. Ctrl-C to stop."
wait "$run"
