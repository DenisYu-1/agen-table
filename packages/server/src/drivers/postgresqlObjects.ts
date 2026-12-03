/** What PostgreSQL lists beside tables, and what its tables are made of. */
import { byName, inOrder, type Session } from './driver.ts';

/** A listing's rows, the values bound to the statement. */
type Listed = (sql: string, values?: string[]) => Promise<Record<string, unknown>[]>;

const text = (value: unknown) => String(value);

/** The table that `$1.$2` names; none of the queries below finds anything without one. */
const TABLE = `(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p', 'f'))`;

/** The names of a constraint's columns, in its order. `numbers` and `relation` are columns of `con`. */
const namesOf = (numbers: string, relation: string) =>
  `ARRAY(SELECT a.attname::text FROM unnest(con.${numbers}) WITH ORDINALITY k(number, place)
     JOIN pg_attribute a ON a.attrelid = con.${relation} AND a.attnum = k.number ORDER BY k.place)`;

/** What the letters of `confdeltype` and `confupdtype` stand for. */
const ACTIONS: Record<string, string> = {
  a: 'NO ACTION',
  r: 'RESTRICT',
  c: 'CASCADE',
  n: 'SET NULL',
  d: 'SET DEFAULT',
};

/** The bits of `pg_trigger.tgtype`. */
const EVENTS = [
  [4, 'INSERT'],
  [8, 'DELETE'],
  [16, 'UPDATE'],
  [32, 'TRUNCATE'],
] as const;
const timingOf = (type: number) => {
  const when = type & 64 ? 'INSTEAD OF' : type & 2 ? 'BEFORE' : 'AFTER';
  return `${when} ${EVENTS.flatMap(([bit, event]) => (type & bit ? [event] : [])).join(' OR ')}`;
};

export function postgresqlObjects(listed: Listed) {
  return {
    views: async (schema) =>
      byName(
        (
          await listed(
            `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = $1 AND c.relkind IN ('v', 'm')`,
            [schema],
          )
        ).map(({ name }) => ({ name: text(name) })),
      ),

    routines: async (schema) =>
      byName(
        (
          await listed(
            `SELECT p.proname AS name, p.prokind AS kind, pg_get_function_arguments(p.oid) AS args,
                    pg_get_function_result(p.oid) AS returns, l.lanname AS language, p.prosecdef AS definer
               FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
               JOIN pg_language l ON l.oid = p.prolang
              WHERE n.nspname = $1 AND p.prokind IN ('f', 'p') ORDER BY args`,
            [schema],
          )
        ).map(({ name, kind, args, returns, language, definer }) => ({
          name: text(name),
          kind: kind === 'f' ? ('function' as const) : ('procedure' as const),
          args: text(args),
          ...(kind === 'f' && { returns: text(returns) }),
          language: text(language),
          security: definer === true ? ('DEFINER' as const) : ('INVOKER' as const),
        })),
      ),

    // Its own roles are left out. Of tables, what was granted to the role itself.
    users: async (schema) =>
      byName(
        (
          await listed(
            `SELECT r.rolname AS name, CASE WHEN r.rolsuper THEN 'SUPERUSER' ELSE concat_ws(', ',
                      CASE WHEN has_schema_privilege(r.oid, n.oid, 'USAGE') THEN 'USAGE' END,
                      CASE WHEN has_schema_privilege(r.oid, n.oid, 'CREATE') THEN 'CREATE' END,
                      (SELECT string_agg(DISTINCT a.privilege_type, ', ' ORDER BY a.privilege_type)
                         FROM pg_class c, aclexplode(c.relacl) a
                        WHERE c.relnamespace = n.oid AND a.grantee = r.oid)) END AS grants
               FROM pg_roles r LEFT JOIN pg_namespace n ON n.nspname = $1
              WHERE r.rolname NOT LIKE 'pg\\_%'`,
            [schema],
          )
        ).map(({ name, grants }) => ({ name: text(name), grants: text(grants) })),
      ),

    async table(schema, table) {
      const of = [schema, table];
      const columns = await listed(
        `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
                pg_get_expr(d.adbin, d.adrelid) AS fallback
           FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = ${TABLE} AND a.attnum > 0 AND NOT a.attisdropped
          ORDER BY a.attnum`,
        of,
      );
      // `conparentid`: a reference to a partitioned table is one, not one for each partition too.
      const constraints = await listed(
        `SELECT con.conname AS name, con.contype AS type, ${namesOf('conkey', 'conrelid')} AS columns,
                fn.nspname AS to_schema, f.relname AS to_table, ${namesOf('confkey', 'confrelid')} AS to_columns,
                con.confdeltype AS on_delete, con.confupdtype AS on_update,
                pg_get_expr(con.conbin, con.conrelid) AS expression
           FROM pg_constraint con
           LEFT JOIN pg_class f ON f.oid = con.confrelid
           LEFT JOIN pg_namespace fn ON fn.oid = f.relnamespace
          WHERE con.conrelid = ${TABLE} AND con.conparentid = 0 AND con.contype IN ('p', 'u', 'f', 'c')`,
        of,
      );
      const indexes = await listed(
        `SELECT i.relname AS name, x.indisunique AS is_unique, am.amname AS method,
                ARRAY(SELECT pg_get_indexdef(x.indexrelid, k, true)
                        FROM generate_series(1, x.indnkeyatts) k ORDER BY k) AS columns
           FROM pg_index x
           JOIN pg_class i ON i.oid = x.indexrelid
           JOIN pg_am am ON am.oid = i.relam
          WHERE x.indrelid = ${TABLE}
            AND NOT EXISTS (SELECT 1 FROM pg_constraint con
                             WHERE con.conindid = x.indexrelid AND con.contype IN ('p', 'u'))`,
        of,
      );
      const triggers = await listed(
        `SELECT tgname AS name, tgtype AS type FROM pg_trigger WHERE tgrelid = ${TABLE} AND NOT tgisinternal`,
        of,
      );
      const ofType = (...types: string[]) => constraints.filter(({ type }) => types.includes(text(type)));
      return inOrder({
        columns: columns.map(({ name, type, nullable, fallback }) => ({
          name: text(name),
          type: text(type),
          nullable: nullable === true,
          ...(fallback !== null && fallback !== undefined && { default: text(fallback) }),
        })),
        keys: ofType('p', 'u').map(({ name, type, columns }) => ({
          name: text(name),
          columns: columns as string[],
          ...(type === 'p' && { primary: true as const }),
        })),
        foreignKeys: ofType('f').map((row) => ({
          name: text(row.name),
          columns: row.columns as string[],
          references: { schema: text(row.to_schema), table: text(row.to_table), columns: row.to_columns as string[] },
          onDelete: ACTIONS[text(row.on_delete)]!,
          onUpdate: ACTIONS[text(row.on_update)]!,
        })),
        indexes: indexes.map(({ name, columns, is_unique, method }) => ({
          name: text(name),
          columns: columns as string[],
          ...(is_unique === true && { unique: true as const }),
          method: text(method),
        })),
        checks: ofType('c').map(({ name, expression }) => ({ name: text(name), expression: text(expression) })),
        triggers: triggers.map(({ name, type }) => ({ name: text(name), timing: timingOf(Number(type)) })),
      });
    },
  } satisfies Partial<Session>;
}
