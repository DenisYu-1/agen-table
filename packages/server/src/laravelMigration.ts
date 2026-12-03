/**
 * A Laravel Migration (an anonymous class, as `artisan make:migration` writes it). `up` runs the previewed
 * statements as they are, so it does what the user saw; `down` runs `downOf`'s statements, and each part it cannot
 * restore is marked `// LOSSY:` above them.
 */
import { downFor, php, placeByPattern, runStatements, type FileGenerator } from './fileGenerator.ts';

const run = (statements: readonly string[], lines?: string[]) => runStatements(statements, (sql) => `DB::unprepared(${php(sql)});`, lines);

export const laravel: FileGenerator = {
  defaults: { folder: 'database/migrations', pattern: '{timestamp}_{name}.php' },
  place: placeByPattern,
  text({ statements, change }) {
    if (!change) return { problem: 'A Laravel Migration needs the changes it undoes in its down step' };
    const down = downFor(change);
    if ('problem' in down) return down;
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
${run(down.statements, down.lossy)}
    }
};
`;
  },
};
