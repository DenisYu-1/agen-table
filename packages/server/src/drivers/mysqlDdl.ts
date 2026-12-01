/** What `SHOW CREATE` of MySQL and MariaDB says an object is made with. */
import type { DdlObject } from '@agentable/shared';
import { noSuch, type Session } from './driver.ts';

/** The column of the answer that holds the statement. */
const COLUMN: Record<DdlObject['kind'], string> = {
  table: 'Create Table',
  view: 'Create View',
  function: 'Create Function',
  procedure: 'Create Procedure',
  event: 'Create Event',
  trigger: 'SQL Original Statement',
};

/** A name between backticks, where nothing but a backtick means anything, whatever the `sql_mode`. */
const quoted = (name: string) => `\`${name.replaceAll('`', '``')}\``;

export function mysqlDdl(rows: (sql: string) => Promise<Record<string, unknown>[]>): Session['ddl'] {
  return async (schema, object) => {
    const { kind, name } = object;
    const [row] = await rows(`SHOW CREATE ${kind.toUpperCase()} ${quoted(schema)}.${quoted(name)}`);
    // A view answers `SHOW CREATE TABLE` too, in other columns.
    if (!row || !(COLUMN[kind] in row)) throw noSuch(object);
    const ddl = row[COLUMN[kind]];
    // A routine's text is left out for who may call it but not read it.
    if (ddl === null) throw new Error(`You may not see the definition of ${kind} ${name}`);
    return String(ddl);
  };
}
