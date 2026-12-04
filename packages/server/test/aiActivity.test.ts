import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aiActivityIn, type AiActivity } from '../src/aiActivity.ts';
import { createMcpServer } from '../src/mcp/server.ts';
import { LIMITS, blocked, denied, type Tool } from '../src/mcp/tools.ts';

const connection = {
  id: 'c1',
  name: 'shop_dev',
  engine: 'mysql',
  tier: 'local',
  access: 'read-only',
  readOnly: false,
  askBeforeWrites: true,
} as const;

/** A tool that runs its statement as `outcome` says. */
const query: Tool = {
  name: 'query',
  title: 'Query',
  description: 'Runs a statement',
  kind: 'read',
  input: { connection: z.string(), sql: z.string() },
  output: { rows: z.array(z.number()) },
  run: async (_context, { sql }) => {
    if (String(sql).startsWith('DELETE')) throw blocked('shop_dev is read-only for AI clients');
    if (String(sql).startsWith('UPDATE')) throw denied('You denied this write');
    if (String(sql).startsWith('SELEC ')) throw new Error(`syntax error near ${String(sql)}`);
    return { rows: [1, 2, 3] };
  },
};

describe('AI activity', () => {
  let dataDir: string;
  let activity: AiActivity;
  let client: Client;
  /** The tools turned off in Settings. */
  let off: string[];

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'agentable-activity-'));
    activity = aiActivityIn(dataDir);
    off = [];
    const server = createMcpServer(
      {
        connections: () => ({ connections: [connection] }),
        record: activity.record,
        session: () => Promise.reject(new Error('no sessions here')),
        approve: () => Promise.reject(denied('nobody to ask here')),
        fileSettings: { format: () => 'sql', get: () => ({ folder: '', pattern: 'x.sql' }) },
        savedQueries: { list: () => ({ queries: [], problems: [] }), read: () => undefined },
        limits: LIMITS,
        toolOn: (name) => !off.includes(name),
      },
      [query],
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    client = new Client({ name: 'claude-code', version: '2.0.0' });
    await client.connect(clientSide);
  });

  afterEach(async () => {
    await client.close();
    activity.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const call = (sql: string) => client.callTool({ name: 'query', arguments: { connection: 'c1', sql } });

  it('records successful, failed, blocked and denied calls, with the Connection they named', async () => {
    expect((await call('SELECT 1')).isError).toBeFalsy();
    expect((await call('SELEC 1')).isError).toBe(true);
    expect((await call('DELETE FROM jobs')).isError).toBe(true);
    expect((await call("UPDATE jobs SET queue = 'mail'")).isError).toBe(true);

    const base = {
      id: expect.any(Number),
      at: expect.any(String),
      client: 'claude-code',
      tool: 'query',
    };
    const named = {
      connection: { id: 'c1' },
      connectionName: 'shop_dev',
      ms: expect.any(Number),
    };
    expect(activity.list().entries).toEqual([
      {
        ...base,
        ...named,
        arguments: JSON.stringify({
          connection: 'c1',
          sql: "UPDATE jobs SET queue = 'mail'",
        }),
        status: 'denied',
        result: 'You denied this write',
      },
      {
        ...base,
        ...named,
        arguments: JSON.stringify({
          connection: 'c1',
          sql: 'DELETE FROM jobs',
        }),
        status: 'blocked',
        result: 'shop_dev is read-only for AI clients',
      },
      {
        ...base,
        ...named,
        arguments: JSON.stringify({ connection: 'c1', sql: 'SELEC 1' }),
        status: 'failed',
        result: 'syntax error near SELEC 1',
      },
      {
        ...base,
        ...named,
        arguments: JSON.stringify({ connection: 'c1', sql: 'SELECT 1' }),
        status: 'ok',
        result: '3 rows',
      },
    ]);
  });

  it('records a call to a tool turned off in Settings as blocked', async () => {
    off = ['query'];
    expect((await call('SELECT 1')).isError).toBe(true);
    expect(activity.list().entries).toMatchObject([
      { tool: 'query', connectionName: 'shop_dev', status: 'blocked', result: expect.stringMatching(/turned off/) },
    ]);
  });

  it('records a call the SDK turns away for its arguments', async () => {
    expect(
      (
        await client.callTool({
          name: 'query',
          arguments: { connection: 'c1' },
        })
      ).isError,
    ).toBe(true);
    expect(activity.list().entries).toMatchObject([
      {
        tool: 'query',
        connectionName: 'shop_dev',
        status: 'failed',
        result: expect.stringMatching(/sql/),
      },
    ]);
  });

  it('keeps passwords out, as the history does, with the message that could quote them', async () => {
    await call("SELEC 1 FROM users WHERE password = 'hunter2'");
    await call("CREATE USER bob IDENTIFIED BY 'hunter2'");
    const { entries } = activity.list();
    expect(JSON.stringify(entries)).not.toMatch(/hunter2/);
    expect(
      entries.map(({ status, result, redacted }) => ({
        status,
        result,
        redacted,
      })),
    ).toEqual([
      { status: 'ok', result: '3 rows', redacted: true },
      { status: 'failed', result: '', redacted: true },
    ]);
  });
});
