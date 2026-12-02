/**
 * A Doctrine Migration (`final class VersionYYYYMMDDHHMMSS extends AbstractMigration`). `up` runs the previewed
 * statements as they are, so it does what the user saw; `down` runs `downOf`'s statements, and each part it cannot
 * restore is marked `// LOSSY:` above them. The class is named from the same moment as the file.
 */
import { downOf } from '@agentable/shared/schemaDown';
import { placeByPattern, type FileGenerator } from './fileGenerator.ts';

/** A PHP single-quoted string. */
const php = (text: string) => `'${text.replace(/[\\']/g, '\\$&')}'`;

const run = (statements: readonly string[], lines: string[] = []) =>
  [...lines, ...statements.map((statement) => `$this->addSql(${php(statement)});`)].map((line) => `        ${line}`).join('\n');

export const doctrine: FileGenerator = {
  defaults: { folder: 'migrations', pattern: 'Version{timestamp}.php' },
  place: placeByPattern,
  text({ statements, change, now = new Date() }) {
    if (!change) return { problem: 'A Doctrine Migration needs the changes it undoes in its down step' };
    let down;
    try {
      down = downOf(change);
    } catch (failure) {
      return { problem: failure instanceof Error ? failure.message : String(failure) };
    }
    const lossy = down.lossy.map((reason) => `// LOSSY: ${reason}`);
    const version = now.toISOString().slice(0, 19).replace(/\D/g, '');
    return `<?php

declare(strict_types=1);

namespace DoctrineMigrations;

use Doctrine\\DBAL\\Schema\\Schema;
use Doctrine\\Migrations\\AbstractMigration;

final class Version${version} extends AbstractMigration
{
    public function getDescription(): string
    {
        return ${php(`alter ${change.table}`)};
    }

    public function up(Schema $schema): void
    {
${run(statements)}
    }

    public function down(Schema $schema): void
    {
${run(down.statements, lossy)}
    }
}
`;
  },
};
