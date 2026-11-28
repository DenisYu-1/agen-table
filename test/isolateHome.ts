import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Vitest and Playwright global setup: test processes inherit a throwaway HOME, which is what `homedir()` reads. */
export default function isolateHome(): () => void {
  const home = mkdtempSync(join(tmpdir(), 'agentable-home-'));
  const real = process.env.HOME;
  process.env.HOME = home;
  return () => {
    process.env.HOME = real;
    rmSync(home, { recursive: true, force: true });
  };
}
