/** What SQLite lists beside tables, and what its tables are made of. */
import { byName, grouped, inOrder, noSuch, type Session } from './driver.ts';
import { checksIn, timingOf } from './sqliteDdl.ts';

/** A statement's rows, the values bound to it. */
type Query = (sql: string, params?: string[]) => Promise<unknown[]>;

const text = (value: unknown) => String(value);

export function sqliteObjects(query: Query) {
  const rows = async (sql: string, params: string[]) => (await query(sql, params)) as Record<string, unknown>[];
  /** The columns of a table's primary key, in its order. */
  const primaryKey = async (table: string) =>
    (await rows('SELECT name FROM pragma_table_xinfo(?) WHERE pk > 0 ORDER BY pk', [table])).map(({ name }) =>
      text(name),
    );

  return {
    views: async (schema) =>
      byName(
        (await rows(`SELECT name FROM pragma_table_list WHERE schema = ? AND type = 'view'`, [schema])).map(
          ({ name }) => ({ name: text(name) }),
        ),
      ),

    // The text each was created with; a table's indexes follow it.
    async ddl(schema, object) {
      const { kind, name } = object;
      // Only `main` is browsed: see `schemas`.
      const [there] =
        schema === 'main' ? await rows('SELECT sql FROM sqlite_schema WHERE type = ? AND name = ?', [kind, name]) : [];
      if (!there) throw noSuch(object);
      // An index of a key's has no text of its own: the table's says it.
      const beside =
        kind === 'table'
          ? await rows(
              `SELECT sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = ? COLLATE NOCASE AND sql IS NOT NULL
                ORDER BY name`,
              [name],
            )
          : [];
      return [there, ...beside].map(({ sql }) => `${text(sql)};`).join('\n\n');
    },

    async table(schema, table) {
      // Only `main` is browsed: see `schemas`.
      const [there] =
        schema === 'main'
          ? await rows(`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?`, [table])
          : [];
      if (!there) return inOrder({ columns: [], keys: [], foreignKeys: [], indexes: [], checks: [], triggers: [] });

      // `hidden = 1` is a column of a virtual table's that `*` does not answer.
      const columns = await rows(
        'SELECT name, type, "notnull" AS not_null, dflt_value, pk FROM pragma_table_xinfo(?) WHERE hidden <> 1 ORDER BY cid',
        [table],
      );
      const primary = await primaryKey(table);
      const listed = await rows('SELECT name, "unique" AS is_unique, origin FROM pragma_index_list(?)', [table]);
      const indexes = [];
      for (const { name, is_unique, origin } of listed) {
        const on = await rows('SELECT name FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno', [text(name)]);
        indexes.push({
          name: text(name),
          // No name: an expression, which the pragmas do not say.
          columns: on.map((column) => text(column.name ?? '<expression>')),
          unique: Number(is_unique) === 1,
          origin: text(origin),
        });
      }
      const referring = await rows(
        `SELECT id, "table" AS to_table, "from" AS column_name, "to" AS to_column, on_delete, on_update
           FROM pragma_foreign_key_list(?) ORDER BY id, seq`,
        [table],
      );
      const foreignKeys = [];
      for (const [, parts] of grouped(referring, ({ id }) => text(id))) {
        const { to_table, to_column, on_delete, on_update } = parts[0]!;
        const names = parts.map(({ column_name }) => text(column_name));
        foreignKeys.push({
          name: names.join(', '),
          columns: names,
          references: {
            schema,
            table: text(to_table),
            // Naming none means the primary key.
            columns: to_column === null ? await primaryKey(text(to_table)) : parts.map((part) => text(part.to_column)),
          },
          onDelete: text(on_delete),
          onUpdate: text(on_update),
        });
      }
      const triggers = await rows(
        `SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? COLLATE NOCASE`,
        [table],
      );

      return inOrder({
        columns: columns.map(({ name, type, not_null, dflt_value, pk }) => ({
          name: text(name),
          type: text(type),
          ...(dflt_value !== null && dflt_value !== undefined && { default: text(dflt_value) }),
          // A single `INTEGER PRIMARY KEY` is the row's number, which is never NULL.
          nullable:
            Number(not_null) === 0 && !(Number(pk) === 1 && primary.length === 1 && /^integer$/i.test(text(type))),
        })),
        // A primary key that is the row's number has no index, so it is read from the columns.
        keys: [
          ...(primary.length ? [{ name: 'PRIMARY', primary: true as const, columns: primary }] : []),
          ...indexes.filter(({ origin }) => origin === 'u').map(({ name, columns }) => ({ name, columns })),
        ],
        indexes: indexes
          .filter(({ origin }) => origin === 'c')
          .map(({ name, columns, unique }) => ({ name, columns, ...(unique && { unique: true as const }) })),
        foreignKeys,
        checks: checksIn(text(there.sql)),
        triggers: triggers.map(({ name, sql }) => ({ name: text(name), timing: timingOf(text(sql)) })),
      });
    },
  } satisfies Partial<Session>;
}
