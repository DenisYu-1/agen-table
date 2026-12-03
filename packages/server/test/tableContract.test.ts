import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { DRIVERS } from '../src/drivers/index.ts';
import { describeEveryEngine } from './contract.ts';

describe('the Driver contract: users', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    if (engine === 'sqlite') {
      it('has no users, as its Driver says', async () => {
        const { databases } = contract;
        await databases.query('sqlite', 'CREATE TABLE orders (id INTEGER)');
        expect(DRIVERS.sqlite.capabilities.grants).toBe(false);
        expect((await contract.connect()).users).toBeUndefined();
      });
      return;
    }
    const mysqlLike = engine !== 'postgresql';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const home = () => (mysqlLike ? contract.databases.name : 'public');
    // Users belong to the server, which every run shares.
    const user = `wb_${randomBytes(6).toString('hex')}`;
    const password = 'Agentable-1';
    const name = mysqlLike ? `${user}@%` : user;

    beforeAll(async () => {
      await sql('CREATE TABLE orders (id INTEGER)');
      if (mysqlLike) {
        await sql(`CREATE USER '${user}'@'%' IDENTIFIED BY '${password}'`);
        await sql(`GRANT SELECT, INSERT ON ${contract.databases.name}.* TO '${user}'@'%'`);
      } else {
        await sql(`CREATE ROLE ${user} LOGIN PASSWORD '${password}'`);
        await sql(`GRANT SELECT, INSERT ON orders TO ${user}`);
      }
    });
    afterAll(async () => {
      if (mysqlLike) await sql(`DROP USER IF EXISTS '${user}'@'%'`);
      else {
        // What it was granted would keep it from being dropped.
        await sql(`DROP OWNED BY ${user}`);
        await sql(`DROP ROLE IF EXISTS ${user}`);
      }
    });

    /** A session signed in as the user that may do little. */
    const asUser = async () => {
      const { host, port, database } = contract.databases[engine];
      const target = { name: 'T', engine, host, port, user, database, tlsMode: 'prefer' as const };
      const session = await DRIVERS[engine].connect(target, { password, timeoutMs: 10_000 });
      onTestFinished(() => session.close());
      return session;
    };

    it('lists every user with what it may do in the schema', async () => {
      const session = await contract.connect({ readOnly: true });
      const users = await session.users!(home());
      expect(users).toContainEqual({ name, grants: mysqlLike ? 'INSERT, SELECT' : 'USAGE, INSERT, SELECT' });
      const admin = users.find((found) => found.name === (mysqlLike ? 'root@%' : 'postgres'))!;
      expect(admin.grants).toContain(mysqlLike ? 'SELECT' : 'SUPERUSER');
    });

    if (mysqlLike) {
      it('says that the users and events may not be listed, and lists the rest', async () => {
        const session = await asUser();
        await expect(session.users!(home())).rejects.toThrow(/denied/i);
        await expect(session.events!(home())).rejects.toThrow(/denied/i);
        expect((await session.tables(home())).map((table) => table.name)).toEqual(['orders']);
        expect((await session.table(home(), 'orders')).columns).toHaveLength(1);
      });
    } else {
      it('says that the users may not be listed, and lists the rest', async () => {
        // Only an administrator who chose to can keep this from a role; this database is the worker's own.
        await sql('REVOKE SELECT ON pg_catalog.pg_roles FROM PUBLIC');
        onTestFinished(async () => void (await sql('GRANT SELECT ON pg_catalog.pg_roles TO PUBLIC')));
        const session = await asUser();
        await expect(session.users!(home())).rejects.toThrow(/permission denied/);
        expect((await session.tables(home())).map((table) => table.name)).toEqual(['orders']);
      });
    }
  });
});

describe('the Driver contract: table structure', () => {
  describeEveryEngine((contract) => {
    const { engine } = contract;
    const mysqlLike = engine === 'mysql' || engine === 'mariadb';
    const sql = (statement: string) => contract.databases.query(engine, statement);
    const home = () => (mysqlLike ? contract.databases.name : engine === 'postgresql' ? 'public' : 'main');
    const quote = (name: string) => (mysqlLike ? `\`${name}\`` : `"${name}"`);
    const structure = async (table: string) => (await contract.connect({ readOnly: true })).table(home(), table);

    beforeAll(async () => {
      await sql('CREATE TABLE customers (id INTEGER NOT NULL, region INTEGER NOT NULL, PRIMARY KEY (id, region))');
      await sql(`CREATE TABLE orders (
        id INTEGER NOT NULL PRIMARY KEY,
        customer_id INTEGER NOT NULL,
        region INTEGER NOT NULL,
        code VARCHAR(20),
        total INTEGER,
        CONSTRAINT orders_code UNIQUE (code),
        CONSTRAINT orders_customer FOREIGN KEY (customer_id, region) REFERENCES customers (id, region)
          ON DELETE CASCADE,
        CONSTRAINT orders_total CHECK (total >= 0)
      )`);
      await sql('CREATE INDEX orders_region ON orders (region, total)');
      // A name that would mean something else inside SQL, and, where it may, a check name another table has too.
      const check = engine === 'mysql' ? 'other_n' : 'orders_total';
      await sql(`CREATE TABLE ${quote("it's here")} (n INTEGER, CONSTRAINT ${check} CHECK (n < 5))`);
      if (engine === 'postgresql') {
        await sql(`CREATE FUNCTION keep() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'`);
        await sql('CREATE TRIGGER orders_audit AFTER INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION keep()');
        await sql('CREATE TRIGGER orders_check BEFORE DELETE ON orders FOR EACH ROW EXECUTE FUNCTION keep()');
      } else {
        const body = mysqlLike ? 'SET @seen = 1' : 'BEGIN SELECT 1; END';
        await sql(`CREATE TRIGGER orders_audit AFTER UPDATE ON orders FOR EACH ROW ${body}`);
        await sql(`CREATE TRIGGER orders_check BEFORE DELETE ON orders FOR EACH ROW ${body}`);
      }
    });

    const integer = { mysql: 'int', mariadb: 'int(11)', postgresql: 'integer', sqlite: 'INTEGER' }[engine];
    const varchar = mysqlLike ? 'varchar(20)' : engine === 'sqlite' ? 'VARCHAR(20)' : 'character varying(20)';

    it('says the columns in their order, with types and whether they take NULL', async () => {
      expect((await structure('orders')).columns).toEqual([
        { name: 'id', type: integer, nullable: false },
        { name: 'customer_id', type: integer, nullable: false },
        { name: 'region', type: integer, nullable: false },
        { name: 'code', type: varchar, nullable: true },
        { name: 'total', type: integer, nullable: true },
      ]);
    });

    it('says the defaults of columns as SQL, none for a column without one', async () => {
      if (engine === 'sqlite') return;
      await sql(`CREATE TABLE ${quote('defaults')} (a INTEGER NOT NULL DEFAULT 7, b VARCHAR(20) DEFAULT 'it''s', c INTEGER, d INTEGER DEFAULT NULL)`);
      const { columns } = await structure('defaults');
      const text = engine === 'postgresql' ? `'it''s'::character varying` : `'it''s'`;
      expect(columns.map(({ default: fallback }) => fallback)).toEqual(['7', text, undefined, undefined]);
    });

    it('says the primary key first, then the unique ones', async () => {
      const primary = engine === 'postgresql' ? 'orders_pkey' : 'PRIMARY';
      // SQLite names the index of a unique constraint itself.
      const unique = engine === 'sqlite' ? 'sqlite_autoindex_orders_1' : 'orders_code';
      expect((await structure('orders')).keys).toEqual([
        { name: primary, primary: true, columns: ['id'] },
        { name: unique, columns: ['code'] },
      ]);
      expect((await structure('customers')).keys[0]!.columns).toEqual(['id', 'region']);
    });

    it('says the foreign keys with what they refer to', async () => {
      expect((await structure('orders')).foreignKeys).toEqual([
        {
          name: engine === 'sqlite' ? 'customer_id, region' : 'orders_customer',
          columns: ['customer_id', 'region'],
          references: { schema: home(), table: 'customers', columns: ['id', 'region'] },
          onDelete: 'CASCADE',
          onUpdate: engine === 'mariadb' ? 'RESTRICT' : 'NO ACTION',
        },
      ]);
    });

    it('says the indexes that are not those of keys', async () => {
      const method = mysqlLike ? { method: 'BTREE' } : engine === 'postgresql' ? { method: 'btree' } : {};
      expect((await structure('orders')).indexes).toEqual([
        // MySQL and MariaDB make an index for a foreign key that has none.
        ...(mysqlLike ? [{ name: 'orders_customer', columns: ['customer_id', 'region'], ...method }] : []),
        { name: 'orders_region', columns: ['region', 'total'], ...method },
      ]);
    });

    it('says the checks of this table only', async () => {
      const { checks } = await structure('orders');
      expect(checks.map(({ name }) => name)).toEqual(['orders_total']);
      expect(checks[0]!.expression).toMatch(/total.*>=.*0/);
      expect((await structure("it's here")).checks).toHaveLength(1);
    });

    it('says the triggers with when they run', async () => {
      expect((await structure('orders')).triggers).toEqual([
        { name: 'orders_audit', timing: engine === 'postgresql' ? 'AFTER INSERT OR UPDATE' : 'AFTER UPDATE' },
        { name: 'orders_check', timing: 'BEFORE DELETE' },
      ]);
    });

    it('says nothing of a table that is not there, whatever its name holds', async () => {
      const nothing = { columns: [], keys: [], foreignKeys: [], indexes: [], checks: [], triggers: [] };
      const session = await contract.connect();
      for (const name of ['nowhere', "x' OR '1'='1", 'x\\']) {
        expect(await session.table(home(), name)).toEqual(nothing);
        expect(await session.table(name, 'orders')).toEqual(nothing);
      }
    });

    if (engine !== 'sqlite') {
      it('keeps apart two tables whose names differ in case only', async () => {
        await sql(`CREATE TABLE ${quote('Orders')} (other INTEGER, CONSTRAINT other_total CHECK (other > 0))`);
        onTestFinished(async () => void (await sql(`DROP TABLE ${quote('Orders')}`)));
        const session = await contract.connect();
        expect((await session.table(home(), 'Orders')).columns.map(({ name }) => name)).toEqual(['other']);
        const lower = await session.table(home(), 'orders');
        expect(lower.columns).toHaveLength(5);
        expect(lower.checks).toHaveLength(1);
      });
    }

    if (engine === 'mysql') {
      it('says the expression of an index on one, and a quoted text in a check as written', async () => {
        await sql(`CREATE TABLE people (name VARCHAR(20) CHECK (name <> 'x'), INDEX people_lower ((LOWER(name))))`);
        const found = await (await contract.connect()).table(home(), 'people');
        expect(found.indexes[0]!.columns[0]).toContain('lower(');
        expect(found.checks[0]!.expression).toContain("'x'");
        expect(found.checks[0]!.expression).not.toContain('\\');
      });
    }

    if (engine === 'sqlite') {
      it('reads unnamed checks, a reference to a primary key and an unsaid trigger time', async () => {
        await sql(`CREATE TABLE lines (
          order_id INTEGER REFERENCES orders, -- CHECK (in a comment)
          note TEXT DEFAULT 'check (me)' CHECK (note <> ')'),
          "n" INTEGER CHECK ((n > 0) AND n < 9) /* CHECK (x) */,
          PRIMARY KEY (order_id, n)
        )`);
        await sql('CREATE TRIGGER IF NOT EXISTS "when lines" UPDATE OF n ON lines BEGIN SELECT 1; END');
        await sql('CREATE UNIQUE INDEX lines_note ON lines (lower(note))');
        const found = await structure('lines');
        expect(found.checks).toEqual([
          { name: 'check 1', expression: "note <> ')'" },
          { name: 'check 2', expression: '(n > 0) AND n < 9' },
        ]);
        expect(found.foreignKeys[0]!.references).toEqual({ schema: 'main', table: 'orders', columns: ['id'] });
        expect(found.triggers).toEqual([{ name: 'when lines', timing: 'BEFORE UPDATE' }]);
        expect(found.keys).toEqual([{ name: 'PRIMARY', primary: true, columns: ['order_id', 'n'] }]);
        expect(found.indexes).toEqual([{ name: 'lines_note', columns: ['<expression>'], unique: true }]);
      });
    }
  });
});
