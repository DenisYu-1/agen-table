import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../scripts/release.sh', import.meta.url));

// A `gh` that keeps its releases in a folder: one file each, holding `draft` or `published`. GitHub itself is
// the only thing stood in for; git and npm are real, against a bare repository as `origin`.
const FAKE_GH = `#!/usr/bin/env bash
set -e
[ ! -e "$GH_STATE/broken-$2" ] || { echo "HTTP 502" >&2; exit 1; }
case "$1 $2" in
  'release list')
    for file in "$GH_STATE"/v*; do
      [ -e "$file" ] || continue
      [[ " $* " == *' --exclude-drafts '* && $(cat "$file") == draft ]] || basename "$file"
    done ;;
  'release create') [ ! -e "$GH_STATE/$3" ] && echo draft > "$GH_STATE/$3" && echo "$4" >> "$GH_STATE/assets" ;;
  'release upload') [ -e "$GH_STATE/$3" ] && echo "$4" >> "$GH_STATE/assets" ;;
  *) exit 1 ;;
esac
`;

// Each test runs git and bash many times over: on a loaded machine that takes longer than the default 5 s.
describe('scripts/release.sh', { timeout: 30_000 }, () => {
  let root: string;
  let state: string;
  let env: NodeJS.ProcessEnv;
  /** The commit the workflow was dispatched on. */
  let dispatched: string;
  let runs = 0;

  const run = (command: string, args: string[], cwd: string) =>
    execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const origin = (...args: string[]) => run('git', args, join(root, 'origin.git'));

  /** A runner of its own, as every job and every re-run gets: a fresh clone at the dispatched commit. */
  function runner(commit = dispatched) {
    const dir = join(root, `runner-${runs++}`);
    run('git', ['clone', '-q', join(root, 'origin.git'), dir], root);
    run('git', ['checkout', '-q', '--detach', commit], dir);
    const release = (...args: string[]) => run('bash', [script, ...args], dir);
    return {
      tag: (version = 'patch') => release('tag', version),
      draft: (tag: string) => release('draft', tag, 'library.tgz'),
      version: () => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version as string,
    };
  }

  const publish = (tag: string) => writeFileSync(join(state, tag), 'published\n');
  const released = (tag: string) => readFileSync(join(state, tag), 'utf8').trim();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentable-release-'));
    state = join(root, 'gh-state');
    const bin = join(root, 'bin');
    mkdirSync(state);
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), FAKE_GH);
    chmodSync(join(bin, 'gh'), 0o755);
    env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, GH_STATE: state };

    run('git', ['init', '-q', '--bare', '-b', 'main', 'origin.git'], root);
    const seed = join(root, 'seed');
    run('git', ['clone', '-q', 'origin.git', seed], root);
    writeFileSync(join(seed, 'package.json'), '{ "name": "agentable", "version": "1.0.0" }\n');
    writeFileSync(join(seed, '.gitignore'), 'library.tgz\n');
    run('git', ['add', '.'], seed);
    run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'start'], seed);
    run('git', ['push', '-q', 'origin', 'HEAD:main'], seed);
    dispatched = run('git', ['rev-parse', 'HEAD'], seed);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('bumps, pushes the commit with its tag, and creates a draft', () => {
    const job = runner();
    expect(job.tag()).toBe('v1.0.1');
    job.draft('v1.0.1');
    expect(origin('log', '-1', '--format=%s', 'main')).toBe('chore: release v1.0.1');
    expect(origin('rev-parse', 'v1.0.1^{commit}')).toBe(origin('rev-parse', 'main'));
    expect(released('v1.0.1')).toBe('draft');
  });

  it.each(['list', 'create'])('finishes the same version when `gh release %s` failed after the push', (command) => {
    const first = runner();
    first.tag();
    writeFileSync(join(state, `broken-${command}`), '');
    expect(() => first.draft('v1.0.1')).toThrow('HTTP 502');
    const pushed = origin('rev-parse', 'main');
    rmSync(join(state, `broken-${command}`));

    // "Re-run failed jobs": the same dispatched commit again.
    const again = runner();
    expect(again.tag()).toBe('v1.0.1');
    expect(again.version()).toBe('1.0.1');
    again.draft('v1.0.1');
    expect(origin('rev-parse', 'main')).toBe(pushed);
    expect(origin('tag')).toBe('v1.0.1');
    expect(released('v1.0.1')).toBe('draft');
  });

  it('finishes it even after main moved on, and on a draft that already exists', () => {
    const first = runner();
    first.draft(first.tag());
    const other = join(root, 'other');
    run('git', ['clone', '-q', 'origin.git', other], root);
    run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'more', '--allow-empty'], other);
    run('git', ['push', '-q', 'origin', 'main'], other);

    const again = runner();
    expect(again.tag()).toBe('v1.0.1');
    again.draft('v1.0.1');
    expect(readFileSync(join(state, 'assets'), 'utf8')).toBe('library.tgz\nlibrary.tgz\n');
  });

  it('finishes it for a new dispatch while main is still at the release commit', () => {
    const first = runner();
    first.draft(first.tag('minor'));
    const next = runner(origin('rev-parse', 'main'));
    expect(next.tag('patch')).toBe('v1.1.0');
    expect(next.tag('1.1.0')).toBe('v1.1.0');
    expect(() => next.tag('2.0.0')).toThrow('v1.1.0 is not published');
  });

  it('starts the next version once the last one is published', () => {
    const first = runner();
    first.draft(first.tag());
    publish('v1.0.1');
    expect(runner(origin('rev-parse', 'main')).tag()).toBe('v1.0.2');
  });

  it('refuses to run a published release again', () => {
    const first = runner();
    first.draft(first.tag());
    publish('v1.0.1');
    expect(() => runner().tag()).toThrow('v1.0.1 is already published');
  });
});
