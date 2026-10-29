#!/usr/bin/env bash
# Owner-run R0/R1 staging only. No real catalogue stage is launched.
set -euo pipefail
umask 077
if [[ ${1:-} != --helper-sha256 || ! ${2:-} =~ ^[0-9a-f]{64}$ ]]; then
  printf '%s\n' 'STOP: first arguments must be --helper-sha256 <64 lowercase hex>' >&2
  exit 1
fi
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
helper="$script_dir/stage-cv2-05a7c.py"
if [[ -L $helper || ! -f $helper ]]; then
  printf '%s\n' 'STOP: missing or symlinked staging helper' >&2
  exit 1
fi
printf '%s  %s\n' "$2" "$helper" | sha256sum --strict --check - >&2
exec python3 -I -B "$helper" "$@"
