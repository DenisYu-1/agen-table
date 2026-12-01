import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Connection } from '@agentable/shared';
import type { connectionsFile } from './connections.ts';
import { sqlite } from './drivers/sqlite.ts';

/**
 * A small shop. SQL rather than a database file: the server ships as one bundled file, and there is then
 * nothing binary to build or to carry beside it.
 */
const STATEMENTS = [
  'CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, city TEXT)',
  'CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price_cents INTEGER NOT NULL)',
  `CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id),
    status TEXT NOT NULL CHECK (status IN ('new', 'paid', 'shipped')), placed_at TEXT NOT NULL)`,
  `CREATE TABLE order_items (order_id INTEGER NOT NULL REFERENCES orders (id),
    product_id INTEGER NOT NULL REFERENCES products (id), quantity INTEGER NOT NULL,
    PRIMARY KEY (order_id, product_id))`,
  'CREATE INDEX orders_customer ON orders (customer_id)',
  `INSERT INTO customers VALUES (1, 'Ada Park', 'ada@example.com', 'Lisbon'),
    (2, 'Boris Novak', 'boris@example.com', 'Zagreb'), (3, 'Chen Wei', 'chen@example.com', 'Singapore'),
    (4, 'Dana Silva', 'dana@example.com', NULL)`,
  `INSERT INTO products VALUES (1, 'Notebook', 650), (2, 'Fountain pen', 3200), (3, 'Ink bottle', 900),
    (4, 'Desk lamp', 4500)`,
  `INSERT INTO orders VALUES (1, 1, 'shipped', '2026-01-12 09:15:00'), (2, 2, 'shipped', '2026-02-03 17:40:00'),
    (3, 1, 'paid', '2026-03-21 11:05:00'), (4, 3, 'new', '2026-04-08 08:30:00'),
    (5, 4, 'paid', '2026-04-19 14:55:00')`,
  `INSERT INTO order_items VALUES (1, 1, 3), (1, 2, 1), (2, 4, 1), (3, 3, 2), (4, 1, 1), (4, 3, 1), (5, 2, 2)`,
];

/** Made aside and moved into place, so an interrupted write leaves no half of a sample. */
async function make(file: string) {
  const aside = `${file}.${randomUUID()}.tmp`;
  try {
    // An empty file is an empty database.
    writeFileSync(aside, '', { flag: 'wx' });
    const target = { name: 'Sample', engine: 'sqlite' as const, file: aside, readOnly: false };
    const session = await sqlite.connect(target, { timeoutMs: 10_000, queryTimeoutMs: 10_000 });
    try {
      for (const statement of STATEMENTS) await session.query(statement);
    } finally {
      await session.close();
    }
    renameSync(aside, file);
  } finally {
    rmSync(aside, { force: true });
  }
}

/**
 * The sample database in the data folder, and the Personal connection to it, each made if it is not there.
 * What the user did to either stays.
 */
export async function openSample(dataDir: string, personal: ReturnType<typeof connectionsFile>): Promise<Connection> {
  // A host may give a relative data folder; a Connection's file is an absolute path.
  const file = resolve(join(dataDir, 'sample-shop.sqlite'));
  if (!existsSync(file)) {
    mkdirSync(resolve(dataDir), { recursive: true, mode: 0o700 });
    await make(file);
  }
  // Looked for and made without waiting in between, so two requests cannot make two.
  return (
    personal.list().find((connection) => connection.engine === 'sqlite' && connection.file === file) ??
    personal.create({ name: 'Sample shop', engine: 'sqlite', file })
  );
}
