import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENGINES } from '@agentable/shared';
import { describe, expect, it } from 'vitest';
import { DRIVERS } from '../src/drivers/index.ts';

describe('the Drivers', () => {
  it('declare what their Engine can do', () => {
    const can = Object.fromEntries(
      ENGINES.map((engine) => [
        engine,
        Object.entries(DRIVERS[engine].capabilities).flatMap(([name, has]) => (has ? [name] : [])),
      ]),
    );
    expect(can).toEqual({
      mysql: ['triggers', 'events', 'routines', 'grants', 'tls', 'ssh'],
      mariadb: ['triggers', 'events', 'routines', 'grants', 'tls', 'ssh'],
      postgresql: ['schemas', 'triggers', 'routines', 'grants', 'tls', 'ssh'],
      sqlite: ['triggers'],
    });
  });

  it('share one Driver for MySQL and MariaDB', () => {
    expect(DRIVERS.mariadb).toBe(DRIVERS.mysql);
  });

  it('name the columns SQLite answers with, also after another session changed the table', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'agentable-'));
    writeFileSync(join(folder, 't.db'), '');
    const connect = () => DRIVERS.sqlite.connect({ engine: 'sqlite', file: join(folder, 't.db') } as never, { timeoutMs: 10_000 });
    const [writer, reader] = [await connect(), await connect()];
    try {
      await writer.run('CREATE TABLE t (a, b)');
      await writer.run('INSERT INTO t VALUES (1, 2)');
      await reader.run('SELECT * FROM t');
      await writer.run('ALTER TABLE t DROP COLUMN a');
      await writer.run('ALTER TABLE t ADD COLUMN c DEFAULT 3');
      const answered = await reader.run('SELECT * FROM t');
      expect('columns' in answered && answered.columns.map(({ name }) => name)).toEqual(['b', 'c']);
    } finally {
      await Promise.all([writer.close(), reader.close()]);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
