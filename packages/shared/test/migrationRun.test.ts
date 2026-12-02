import { describe, expect, it } from 'vitest';
import { argvOf, canRunMigration } from '../src/migrationRun.ts';

describe('the command that runs a Migration', () => {
  it('is split into words, as a shell would split plain words and quotes, with no shell', () => {
    expect(argvOf('./vendor/bin/sail artisan migrate')).toEqual(['./vendor/bin/sail', 'artisan', 'migrate']);
    expect(argvOf(`  php  artisan migrate --path="database/my migrations" --x='a b' `)).toEqual([
      'php',
      'artisan',
      'migrate',
      '--path=database/my migrations',
      '--x=a b',
    ]);
  });

  it('refuses what only a shell could run, so that the shown text is all that runs', () => {
    expect(argvOf('')).toEqual({ problem: 'The command is empty' });
    expect(argvOf('a && b')).toMatchObject({ problem: expect.stringContaining('&') });
    expect(argvOf('a | b')).toMatchObject({ problem: expect.any(String) });
    expect(argvOf('a; b')).toMatchObject({ problem: expect.any(String) });
    expect(argvOf('echo $(id)')).toMatchObject({ problem: expect.any(String) });
    expect(argvOf('echo `id`')).toMatchObject({ problem: expect.any(String) });
    expect(argvOf('a > out')).toMatchObject({ problem: expect.any(String) });
    expect(argvOf('echo "unclosed')).toMatchObject({ problem: expect.stringContaining('quote') });
    // Inside quotes these are plain text for the program.
    expect(argvOf('echo "a | b"')).toEqual(['echo', 'a | b']);
  });

  it('is offered for local and test Tiers only, never for a missing or unknown one', () => {
    expect([undefined, 'local', 'test', 'staging', 'production', 'other'].map((tier) => canRunMigration(tier as never))).toEqual([
      false,
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});
