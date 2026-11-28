#!/usr/bin/env bash
# Runs the Desktop suite against an installer exactly as it is uploaded: `smokeInstaller.sh <file>.dmg|.AppImage`.
# The AppImage mounts itself, which takes FUSE 2; without it, set APPIMAGE_EXTRACT_AND_RUN=1.
set -euo pipefail

# A glob matching two files, or none, must not leave one unchecked.
if [ $# -ne 1 ] || [ ! -f "$1" ]; then
  echo "usage: smokeInstaller.sh <one installer>, got: $*" >&2
  exit 1
fi
file=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")

case $file in
  *.dmg)
    mount=$(mktemp -d)
    hdiutil attach "$file" -nobrowse -readonly -mountpoint "$mount" >/dev/null
    trap 'hdiutil detach "$mount" -force >/dev/null' EXIT
    app=$mount/Agentable.app/Contents/MacOS/Agentable
    ;;
  *.AppImage) app=$file ;;
  *)
    echo "not an installer this script knows: $file" >&2
    exit 1
    ;;
esac

cd "$(dirname "$0")/../packages/desktop"
AGENTABLE_APP=$app pnpm exec playwright test
