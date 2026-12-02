import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SchemaChange } from '@agentable/shared/schemaDown';
import { describe, expect, it } from 'vitest';
import { doctrine } from '../src/doctrineMigration.ts';

const change: SchemaChange = {
  engine: 'mysql',
  schema: 'shop',
  table: 'orders',
  columns: [
    { kind: 'drop', name: 'old' },
    { kind: 'add', column: { name: 'tag', type: 'varchar(20)', nullable: true, default: "'it''s'" } },
  ],
  indexes: [],
  before: { columns: [{ name: 'old', type: 'int', nullable: false }], indexes: [] },
};
const statements = [
  'ALTER TABLE `shop`.`orders` DROP COLUMN `old`;',
  "ALTER TABLE `shop`.`orders` ADD COLUMN `tag` varchar(20) NULL DEFAULT 'it''s';",
];
const now = new Date('2026-01-02T03:04:05Z');
const text = (given: Partial<Parameters<typeof doctrine.text>[0]> = {}) => {
  const made = doctrine.text({ statements, change, now, ...given });
  if (typeof made !== 'string') throw new Error(made.problem);
  return made;
};

describe('the Doctrine Migration generator', () => {
  it('is a Version class whose up runs the previewed statements and whose down undoes them', () => {
    expect(text()).toBe(`<?php

declare(strict_types=1);

namespace DoctrineMigrations;

use Doctrine\\DBAL\\Schema\\Schema;
use Doctrine\\Migrations\\AbstractMigration;

final class Version20260102030405 extends AbstractMigration
{
    public function getDescription(): string
    {
        return 'alter orders';
    }

    public function up(Schema $schema): void
    {
        $this->addSql('ALTER TABLE \`shop\`.\`orders\` DROP COLUMN \`old\`;');
        $this->addSql('ALTER TABLE \`shop\`.\`orders\` ADD COLUMN \`tag\` varchar(20) NULL DEFAULT \\'it\\'\\'s\\';');
    }

    public function down(Schema $schema): void
    {
        // LOSSY: Column "old" is added again empty: its data is not restored
        $this->addSql('ALTER TABLE \`shop\`.\`orders\` DROP COLUMN \`tag\`;');
        $this->addSql('ALTER TABLE \`shop\`.\`orders\` ADD COLUMN \`old\` int NOT NULL;');
    }
}
`);
  });

  it('writes no lossy comment when nothing is lost', () => {
    const made = text({ statements: ['x;'], change: { ...change, columns: [{ kind: 'rename', from: 'a', to: 'b' }] } });
    expect(made).not.toContain('LOSSY');
  });

  it('escapes a backslash and a quote in a statement and in the description', () => {
    expect(text({ statements: ["SELECT '\\';"] })).toContain("$this->addSql('SELECT \\'\\\\\\';');");
    expect(text({ change: { ...change, table: "o'r" } })).toContain("return 'alter o\\'r';");
  });

  it('asks for the changes it undoes with', () => {
    expect(doctrine.text({ statements, now })).toEqual({ problem: expect.stringContaining('Doctrine') });
  });

  const hasPhp = (() => {
    try {
      execFileSync('php', ['-v'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  it.skipIf(!hasPhp)('is valid PHP', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentable-php-'));
    try {
      const file = join(dir, 'm.php');
      writeFileSync(file, text({ statements: ["ALTER TABLE `a` ADD `b` text DEFAULT 'it''s \\ ok';"] }));
      expect(execFileSync('php', ['-l', file], { encoding: 'utf8' })).toContain('No syntax errors');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the file as a Version is, with its own default folder and pattern', () => {
    expect(doctrine.defaults).toEqual({ folder: 'migrations', pattern: 'Version{timestamp}.php' });
    expect(doctrine.place(doctrine.defaults, { table: 'orders', now }, () => [])).toEqual({
      folder: 'migrations',
      name: 'Version20260102030405.php',
    });
  });
});
