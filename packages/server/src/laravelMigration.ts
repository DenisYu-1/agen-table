/**
 * A Laravel Migration (an anonymous class, as `artisan make:migration` writes it). `up` runs the previewed
 * statements as they are, so it does what the user saw; `down` runs `downOf`'s statements, and each part it cannot
 * restore is marked `// LOSSY:` above them.
 */
import { downOf } from '@agentable/shared/schemaDown';
import { placeByPattern, type FileGenerator } from './fileGenerator.ts';

/** A PHP single-quoted string. */
const php = (text: string) => `'${text.replace(/[\\']/g, '\\$&')}'`;

const run = (statements: readonly string[], lines: string[] = []) =>
  [...lines, ...statements.map((statement) => `DB::unprepared(${php(statement)});`)].map((line) => `        ${line}`).join('\n');

export const laravel: FileGenerator = {
  defaults: { folder: 'database/migrations', pattern: '{timestamp}_{name}.php' },
  place: placeByPattern,
  text({ statements, change }) {
    if (!change) return { problem: 'A Laravel Migration needs the changes it undoes in its down step' };
    let down;
    try {
      down = downOf(change);
    } catch (failure) {
      return { problem: failure instanceof Error ? failure.message : String(failure) };
    }
    const lossy = down.lossy.map((reason) => `// LOSSY: ${reason}`);
    return `<?php

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Support\\Facades\\DB;

return new class extends Migration
{
    public function up(): void
    {
${run(statements)}
    }

    public function down(): void
    {
${run(down.statements, lossy)}
    }
};
`;
  },
};
