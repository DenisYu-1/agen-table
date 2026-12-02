/** What MySQL and MariaDB list beside tables, and what their tables are made of. */
import type { RoutineInfo } from '@agentable/shared';
import { byName, grouped, inOrder, type Session } from './driver.ts';

/** A listing's rows, the values bound to the statement. */
type Listed = (sql: string, values?: string[]) => Promise<Record<string, unknown>[]>;

const text = (value: unknown) => String(value);

/**
 * A column's default as SQL to write after `DEFAULT`. MariaDB says it so; MySQL says a literal without its
 * quotes and an expression (`DEFAULT_GENERATED`) as it is, so those are told apart here.
 */
function defaultOf(value: unknown, extra: string): { default?: string } {
  if (value === null || value === undefined) return {};
  const said = text(value);
  if (/\bDEFAULT_GENERATED\b/i.test(extra)) return { default: /^current_timestamp/i.test(said) ? said : `(${said})` };
  if (/^(?:NULL|-?\d+(?:\.\d+)?|current_timestamp(?:\(\d*\))?|'(?:[^']|'')*')$/i.test(said)) {
    return said.toUpperCase() === 'NULL' ? {} : { default: said };
  }
  return { default: `'${said.replaceAll("'", "''")}'` };
}

export function mysqlObjects(listed: Listed) {
  return {
    views: async (schema) =>
      byName(
        (
          await listed(
            `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ? AND table_type = 'VIEW'`,
            [schema],
          )
        ).map(({ name }) => ({ name: text(name) })),
      ),

    async routines(schema) {
      const routines = await listed(
        `SELECT routine_name AS name, routine_type AS type, routine_body AS body, external_language AS language,
                security_type AS security
           FROM information_schema.routines
          WHERE routine_schema = ? AND routine_type IN ('FUNCTION', 'PROCEDURE')`,
        [schema],
      );
      // Position 0 is what a function answers.
      const parameters = await listed(
        `SELECT specific_name AS routine, routine_type AS type, ordinal_position AS position,
                parameter_mode AS mode, parameter_name AS name, dtd_identifier AS data_type
           FROM information_schema.parameters WHERE specific_schema = ? ORDER BY ordinal_position`,
        [schema],
      );
      return byName(
        routines.map(({ name, type, body, language, security }): RoutineInfo => {
          const mine = parameters.filter((parameter) => parameter.routine === name && parameter.type === type);
          const returns = mine.find(({ position }) => Number(position) === 0);
          const args = mine
            .filter((parameter) => parameter !== returns)
            .map(({ mode, name, data_type }) =>
              [mode === 'IN' ? '' : mode, name, data_type].filter(Boolean).join(' '),
            );
          return {
            name: text(name),
            kind: type === 'FUNCTION' ? 'function' : 'procedure',
            args: args.join(', '),
            ...(returns && { returns: text(returns.data_type) }),
            // `routine_body` says `EXTERNAL` for one in another language, which the other column then names.
            language: text(body === 'EXTERNAL' ? language : body),
            security: security === 'INVOKER' ? 'INVOKER' : 'DEFINER',
          };
        }),
      );
    },

    async events(schema) {
      const events = await listed(
        `SELECT event_name AS name, event_type AS type, interval_value AS every, interval_field AS unit,
                CAST(execute_at AS CHAR) AS at, status AS state
           FROM information_schema.events WHERE event_schema = ?`,
        [schema],
      );
      // Without the right to, the table above is only empty; this says so.
      if (!events.length) {
        try {
          await listed(`SHOW EVENTS FROM \`${schema.replaceAll('`', '``')}\``);
        } catch (error) {
          const { code } = error as { code?: string };
          if (code !== 'ER_BAD_DB_ERROR' && code !== 'ER_WRONG_DB_NAME') throw error;
        }
      }
      return byName(
        events.map(({ name, type, every, unit, at, state }) => ({
          name: text(name),
          schedule: type === 'ONE TIME' ? `AT ${text(at)}` : `EVERY ${text(every)} ${text(unit)}`,
          status: text(state),
        })),
      );
    },

    async users(schema) {
      // `information_schema` shows only one's own without the right to read this, and says nothing.
      const users = await listed(
        `SELECT CONCAT(User, '@', Host) AS name, CONCAT('''', User, '''@''', Host, '''') AS grantee FROM mysql.user`,
      );
      // A schema's grants name it by a pattern, as `LIKE` takes it.
      const grants = await listed(
        `SELECT grantee, privilege_type AS privilege FROM information_schema.user_privileges
          WHERE privilege_type <> 'USAGE'
          UNION SELECT grantee, privilege_type FROM information_schema.schema_privileges WHERE ? LIKE table_schema`,
        [schema],
      );
      const of = new Map(grouped(grants, ({ grantee }) => text(grantee)));
      return byName(
        users.map(({ name, grantee }) => ({
          name: text(name),
          grants: (of.get(text(grantee)) ?? [])
            .map(({ privilege }) => text(privilege))
            .sort()
            .join(', '),
        })),
      );
    },

    async table(schema, table) {
      const of = [schema, table];
      const columns = await listed(
        `SELECT column_name AS name, column_type AS type, is_nullable AS nullable,
                column_default AS fallback, extra FROM information_schema.columns
          WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`,
        of,
      );
      // `*`: MariaDB has no `expression`, which is what MySQL says of an index on one.
      const indexed = await listed(
        `SELECT * FROM information_schema.statistics WHERE table_schema = ? AND table_name = ?
          ORDER BY index_name, seq_in_index`,
        of,
      );
      const referring = await listed(
        `SELECT k.constraint_name AS name, k.column_name AS column_name, k.referenced_table_schema AS to_schema,
                k.referenced_table_name AS to_table, k.referenced_column_name AS to_column,
                r.delete_rule AS on_delete, r.update_rule AS on_update
           FROM information_schema.key_column_usage k
           JOIN information_schema.referential_constraints r ON r.constraint_schema = k.constraint_schema
            AND r.constraint_name = k.constraint_name AND r.table_name = k.table_name
          WHERE k.table_schema = ? AND k.table_name = ? AND k.referenced_table_name IS NOT NULL
          ORDER BY k.ordinal_position`,
        of,
      );
      const constrained = await listed(
        `SELECT constraint_name AS name FROM information_schema.table_constraints
          WHERE table_schema = ? AND table_name = ? AND constraint_type = 'CHECK'`,
        of,
      );
      // `*`: MariaDB names checks by their table, and says which; MySQL by their schema, and has no table here.
      const checks = constrained.length
        ? await listed(`SELECT * FROM information_schema.check_constraints WHERE constraint_schema = ?`, [schema])
        : [];
      const checked = new Set(constrained.map(({ name }) => text(name)));
      const triggers = await listed(
        `SELECT trigger_name AS name, CONCAT(action_timing, ' ', event_manipulation) AS timing
           FROM information_schema.triggers WHERE event_object_schema = ? AND event_object_table = ?`,
        of,
      );

      const indexes = grouped(indexed, (row) => text(row.INDEX_NAME)).map(([name, rows]) => ({
        name,
        unique: Number(rows[0]!.NON_UNIQUE) === 0,
        method: text(rows[0]!.INDEX_TYPE),
        columns: rows.map((row) => text(row.COLUMN_NAME ?? row.EXPRESSION)),
      }));
      return inOrder({
        columns: columns.map(({ name, type, nullable, fallback, extra }) => ({
          name: text(name),
          type: text(type),
          nullable: nullable === 'YES',
          ...defaultOf(fallback, text(extra)),
        })),
        // Here a unique index is a unique key.
        keys: indexes
          .filter(({ unique }) => unique)
          .map(({ name, columns }) => ({ name, columns, ...(name === 'PRIMARY' && { primary: true as const }) })),
        indexes: indexes
          .filter(({ unique }) => !unique)
          .map(({ name, columns, method }) => ({ name, columns, method })),
        foreignKeys: grouped(referring, (row) => text(row.name)).map(([name, rows]) => ({
          name,
          columns: rows.map((row) => text(row.column_name)),
          references: {
            schema: text(rows[0]!.to_schema),
            table: text(rows[0]!.to_table),
            columns: rows.map((row) => text(row.to_column)),
          },
          onDelete: text(rows[0]!.on_delete),
          onUpdate: text(rows[0]!.on_update),
        })),
        checks: checks
          .filter((row) => checked.has(text(row.CONSTRAINT_NAME)) && (row.TABLE_NAME ?? table) === table)
          .map((row) => ({
            name: text(row.CONSTRAINT_NAME),
            // MySQL answers the expression escaped, as inside a string.
            expression:
              row.TABLE_NAME === undefined
                ? text(row.CHECK_CLAUSE).replace(/\\(['\\])/g, '$1')
                : text(row.CHECK_CLAUSE),
          })),
        triggers: triggers.map(({ name, timing }) => ({ name: text(name), timing: text(timing) })),
      });
    },
  } satisfies Partial<Session>;
}
