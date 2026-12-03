import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SchemaChange } from '@agentable/shared/schemaDown';
import { describe, expect, it } from 'vitest';
import { laravel } from '../src/laravelMigration.ts';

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
  "ALTER TABLE `shop`.`orders` DROP COLUMN `old`;",
  "ALTER TABLE `shop`.`orders` ADD COLUMN `tag` varchar(20) NULL DEFAULT 'it''s';",
];
const text = (given: Partial<Parameters<typeof laravel.text>[0]> = {}) => {
  const made = laravel.text({ statements, change, ...given });
  if (typeof made !== 'string') throw new Error(made.problem);
  return made;
};

describe('the Laravel Migration generator', () => {
  it('is an anonymous Migration whose up runs the previewed statements as they are', () => {
    expect(text()).toBe(`<?php

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Support\\Facades\\DB;

return new class extends Migration
{
    public function up(): void
    {
        DB::unprepared('ALTER TABLE \`shop\`.\`orders\` DROP COLUMN \`old\`;');
        DB::unprepared('ALTER TABLE \`shop\`.\`orders\` ADD COLUMN \`tag\` varchar(20) NULL DEFAULT \\'it\\'\\'s\\';');
    }

    public function down(): void
    {
        // LOSSY: Column "old" is added again empty: its data is not restored
        DB::unprepared('ALTER TABLE \`shop\`.\`orders\` DROP COLUMN \`tag\`;');
        DB::unprepared('ALTER TABLE \`shop\`.\`orders\` ADD COLUMN \`old\` int NOT NULL;');
    }
};
`);
  });

  it('writes no lossy comment when nothing is lost', () => {
    const made = text({
      statements: ['x;'],
      change: { ...change, columns: [{ kind: 'rename', from: 'a', to: 'b' }] },
    });
    expect(made).not.toContain('LOSSY');
    expect(made).toContain("RENAME COLUMN `b` TO `a`;");
  });

  it('escapes a backslash in a statement', () => {
    expect(text({ statements: ["SELECT '\\';"] })).toContain("DB::unprepared('SELECT \\'\\\\\\';');");
  });

  it('asks for the changes it undoes with', () => {
    expect(laravel.text({ statements })).toEqual({ problem: expect.stringContaining('Laravel') });
  });

  // Where PHP is installed, the file is checked by PHP itself.
  const hasPhp = (() => {
    try {
      execFileSync('php', ['-v'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  it.skipIf(!hasPhp)('is valid PHP, with quotes and backslashes in the statements', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentable-php-'));
    try {
      const file = join(dir, 'm.php');
      writeFileSync(file, text({ statements: ["ALTER TABLE `a` ADD `b` text DEFAULT 'it''s \\ ok';"] }));
      expect(execFileSync('php', ['-l', file], { encoding: 'utf8' })).toContain('No syntax errors');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the file as a Migration is, with its own default folder and pattern', () => {
    expect(laravel.defaults).toEqual({ folder: 'database/migrations', pattern: '{timestamp}_{name}.php' });
    const placed = laravel.place(laravel.defaults, { table: 'orders', now: new Date('2026-01-02T03:04:05Z') }, () => []);
    expect(placed).toEqual({ folder: 'database/migrations', name: '20260102030405_alter_orders.php' });
  });
});
