## Installing on macOS

Download the `.dmg` for your Mac: `arm64` for Apple Silicon (M1 and later), `x64` for Intel. The app is not notarized, so macOS blocks the first launch ("damaged" or "cannot verify"). Allow it once:

- **System Settings → Privacy & Security** → scroll down → **Open Anyway** next to Agentable (the first dialog only offers to bin the app; it appears in Settings after that attempt), or
- run `xattr -cr /Applications/Agentable.app` in Terminal.

## Installing on Linux

Download the `.AppImage` (x86_64), make it executable (`chmod +x Agentable-*.AppImage`) and run it. It needs FUSE 2 (`libfuse2`), or start it with `--appimage-extract-and-run`.

## Embedding

`agentable-<version>.tgz` is the library, for a program that shows Agentable inside itself. It is not on the npm registry: depend on this file's URL.
