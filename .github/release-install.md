## Installing on macOS

Download the `.dmg` for your Mac: `arm64` for Apple Silicon (M1 and later), `x64` for Intel. The app is not notarized, so macOS blocks the first launch ("damaged" or "cannot verify"). Allow it once:

- **System Settings → Privacy & Security** → scroll down → **Open Anyway** next to Agentable (the first dialog only offers to bin the app; it appears in Settings after that attempt), or
- run `xattr -cr /Applications/Agentable.app` in Terminal.

## Installing on Linux

Download the `.AppImage` (x86_64), make it executable (`chmod +x Agentable-*.AppImage`) and run it. It needs FUSE 2 (`libfuse2`, or `libfuse2t64` from Ubuntu 24.04), or start it with `--appimage-extract-and-run`.

### Ubuntu 24.04 and later: keep the sandbox on

Do this before the first launch. These systems stop ordinary programs from creating user namespaces, which Agentable's sandbox is built on. Where they are blocked, the AppImage's launcher starts the app **without its sandbox**, and says nothing.

Allow them for Agentable alone. Put the AppImage where it will stay, then run this with its full path:

```sh
APPIMAGE="$HOME/Applications/Agentable.AppImage"   # your path

sudo tee /etc/apparmor.d/agentable >/dev/null <<EOF
abi <abi/4.0>,
include <tunables/global>

profile agentable "$APPIMAGE" flags=(unconfined) {
  userns,
  include if exists <local/agentable>
}
EOF
sudo apparmor_parser -r /etc/apparmor.d/agentable
```

The profile names the file, so run it again if you rename or move the AppImage. To check, start Agentable and run `pgrep -af agentable`: no line may contain `--no-sandbox`. Other distributions that restrict user namespaces need the same permission by their own means.

## Embedding

`agentable-<version>.tgz` is the library, for a program that shows Agentable inside itself. It is not on the npm registry: depend on this file's URL.
