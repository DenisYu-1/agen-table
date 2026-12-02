/**
 * Running a new Migration with the Project's own command (for example `./vendor/bin/sail artisan migrate`). Pure; the
 * server runs it. The command is kept in the data folder only, and is run without a shell: it is split into words
 * here, and a character that only a shell understands is refused, so the text the user confirms is what runs.
 */
import type { Tier } from './index.ts';
import type { Checked } from './sqlFile.ts';

/** The Tiers whose Connections may be offered a run. */
export const RUN_TIERS: readonly Tier[] = ['local', 'test'];

/** A Connection with no Tier (or an unknown one) is not offered a run: only a Tier that was chosen says it is safe. */
export const canRunMigration = (tier?: Tier) => tier !== undefined && RUN_TIERS.includes(tier);

export interface MigrationRunSettings {
  /** What the Project's user stored; empty when there is none. */
  command: string;
  /** Whether this Connection's Tier is one that is offered a run. */
  offered: boolean;
}

export interface MigrationRunRequest {
  project: string;
  /** The Connection the change was made on; its Tier decides. */
  id: string;
  /** What the user confirmed: it must be the stored command. */
  command: string;
}

export interface MigrationRunResult {
  /** The words that were run, the first being the program. */
  argv: string[];
  /** Null when the program did not start or was stopped. */
  exitCode: number | null;
  /** Standard output and error together, in the order they came; cut when long. */
  output: string;
  /** Why it did not run or did not finish. */
  problem?: string;
}

const SHELL_ONLY = /[|&;<>`()\n\r]|\$[({]/;

/** The command as the words to run, or why it cannot be one. Single and double quotes group words; there is no other escape. */
export function argvOf(command: string): Checked<string[]> {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = undefined;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (quote) return { problem: `A ${quote} quote is not closed` };
  if (word !== undefined) words.push(word);
  // Outside quotes only: inside, these are plain text to the program.
  const bare = command.replace(/"[^"]*"|'[^']*'/g, '');
  const found = SHELL_ONLY.exec(bare)?.[0];
  if (found) {
    return { problem: `${JSON.stringify(found)} is for a shell, and the command is not run by one: write one program and its arguments` };
  }
  if (!words.length) return { problem: 'The command is empty' };
  return words;
}
