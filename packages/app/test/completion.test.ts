import { CompletionContext } from '@codemirror/autocomplete';
import { sql } from '@codemirror/lang-sql';
import { EditorState } from '@codemirror/state';
import { API_PATHS, type Engine } from '@agentable/shared';
import { describe, expect, it } from 'vitest';
import type { FetchJson } from '../src/api.ts';
import { DIALECTS, schemaCompletion } from '../src/completion.ts';

const SCHEMAS = [
  { name: 'shop', isDefault: true },
  { name: 'archive' },
];
const TABLES: Record<string, string[]> = { shop: ['orders', 'Customers'], archive: ['old_orders'] };
const COLUMNS: Record<string, string[]> = {
  'shop.orders': ['id', 'placed_at'],
  'shop.Customers': ['id', 'name'],
  'archive.old_orders': ['closed_at'],
};

/** What the server answers of a connected Connection, and what was asked of it. */
function server(connected = true) {
  const asked: string[] = [];
  const fetchJson: FetchJson = async (path) => {
    const { pathname, searchParams } = new URL(path, 'http://localhost');
    asked.push(pathname);
    const schema = searchParams.get('schema')!;
    if (pathname === API_PATHS.explorer) return { connected: connected ? [{ id: 'one' }] : [] };
    if (pathname === API_PATHS.explorerSchemas) return SCHEMAS;
    if (pathname === API_PATHS.explorerTables) return TABLES[schema]!.map((name) => ({ name }));
    if (pathname === API_PATHS.explorerObjects) return schema === 'shop' ? [{ name: 'recent' }] : [];
    const columns = COLUMNS[`${schema}.${searchParams.get('table')}`]!;
    return { columns: columns.map((name) => ({ name })) };
  };
  return { fetchJson, asked };
}

/** What is offered with the cursor at `|`; `explicit`: asked for with the keyboard. */
async function offered(written: string, { engine = 'postgresql' as Engine, explicit = false, connected = true } = {}) {
  const at = written.indexOf('|');
  const doc = written.slice(0, at) + written.slice(at + 1);
  const dialect = DIALECTS[engine];
  const state = EditorState.create({ doc, extensions: [sql({ dialect })] });
  const source = schemaCompletion(server(connected).fetchJson, { id: 'one' }, engine);
  const result = await source(new CompletionContext(state, at, explicit));
  return result?.options.map(({ label, apply }) => (typeof apply === 'string' ? apply : label)) ?? [];
}

describe('completion of tables and columns', () => {
  it('offers the tables and views of the default schema, and the schemas', async () => {
    const found = await offered('SELECT * FROM o|');
    expect(found).toEqual(expect.arrayContaining(['orders', 'recent', 'shop', 'archive']));
    expect(found).not.toContain('old_orders');
  });

  it('quotes a name that the dialect would otherwise read as another', async () => {
    expect(await offered('SELECT * FROM C|')).toContain('"Customers"');
    expect(await offered('SELECT * FROM C|', { engine: 'mysql' })).toContain('`Customers`');
  });

  it('offers the columns of a table after its name or its alias, and no others', async () => {
    expect(await offered('SELECT orders.| FROM orders')).toEqual(['id', 'placed_at']);
    expect(await offered('SELECT o.| FROM orders AS o')).toEqual(['id', 'placed_at']);
    expect(await offered('SELECT * FROM orders o JOIN "Customers" c ON c.|')).toEqual(['id', 'name']);
  });

  it('offers the columns of the tables a statement names, without a name before them', async () => {
    const found = await offered('SELECT pl| FROM orders;\nSELECT * FROM "Customers"');
    expect(found).toContain('placed_at');
    expect(found).not.toContain('name');
  });

  it('offers what is in another schema after its name', async () => {
    expect(await offered('SELECT * FROM archive.|')).toEqual(['old_orders']);
    expect(await offered('SELECT archive.old_orders.| FROM archive.old_orders')).toEqual(['closed_at']);
  });

  it('offers nothing before anything is typed, unless asked', async () => {
    expect(await offered('SELECT |')).toEqual([]);
    expect(await offered('SELECT |', { explicit: true })).toContain('orders');
  });

  it('asks nothing inside text or a comment, and nothing of a Connection that is not connected', async () => {
    expect(await offered("SELECT 'or|'", { explicit: true })).toEqual([]);
    expect(await offered('SELECT 1 -- or|', { explicit: true })).toEqual([]);
    expect(await offered('SELECT * FROM o|', { connected: false })).toEqual([]);
  });
});
