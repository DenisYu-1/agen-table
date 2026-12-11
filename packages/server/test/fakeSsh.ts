import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Writes an `ssh` into `dir` that signs in by asking its askpass for a PIN (the right one is `STUB_PIN`, or 1234), after a
 * touch notice when `STUB_TOUCH` is set, and keeps the master's socket until it is killed. A stream (`-W`) echoes. The path is returned.
 */
export function fakeSsh(dir: string): string {
  const path = join(dir, 'ssh');
  writeFileSync(
    path,
    `#!/bin/sh
for a in "$@"; do
  case "$a" in -G) exit 0;; -V) echo "OpenSSH_9.0p1" >&2; exit 0;; -M) master=1;; check) check=1;; esac
  [ "$prev" = "-S" ] && sock="$a"
  prev="$a"
done
[ -n "$check" ] && { [ -e "$sock" ] && exit 0; exit 255; }
case " $* " in *" -O exit "*) exit 0;; esac
[ -z "$master" ] && exec cat
if [ -n "$STUB_TOUCH" ]; then
  SSH_ASKPASS_PROMPT=none "$SSH_ASKPASS" "Confirm user presence for key" &
  pid=$!; sleep 1.5; kill $pid
fi
for try in 1 2; do
  pin=$("$SSH_ASKPASS" "Enter PIN for ED25519-SK key: ") || { echo "Permission denied (cancelled)" >&2; exit 255; }
  [ "$pin" = "\${STUB_PIN:-1234}" ] && { : > "$sock"; trap 'exit 0' TERM; while :; do sleep 0.1; done; }
  echo "Bad PIN" >&2
done
echo "Permission denied (publickey)." >&2
exit 255
`,
    { mode: 0o755 },
  );
  return path;
}
