/**
 * Completion of schemas, tables and columns, from what the explorer's session introspects. Nothing is kept
 * here: the server keeps what was read until the explorer is refreshed, so every completion asks it.
 */
import type { CompletionSource } from '@codemirror/autocomplete';
import { MariaSQL, MySQL, PostgreSQL, schemaCompletionSource, SQLite, type SQLDialect } from '@codemirror/lang-sql';
import { syntaxTree } from '@codemirror/language';
import {
  API_PATHS,
  type ConnectionRef,
  type Engine,
  type ExplorerState,
  type SchemaInfo,
  type SchemaObjects,
  type TableInfo,
  type TableStructure,
} from '@agentable/shared';
import { statementAt, tokensOf } from '@agentable/shared/sql';
import { explorerPath, type FetchJson } from './api.ts';

export const DIALECTS: Record<Engine, SQLDialect> = {
  mysql: MySQL,
  mariadb: MariaSQL,
  postgresql: PostgreSQL,
  sqlite: SQLite,
};

/** A table's columns take several questions of the database: no more tables than this are asked about. */
const TABLES_READ = 20;

/** The words and quoted names of the statement at the cursor, in lower case: what it may be speaking of. */
function namedIn(engine: Engine, text: string, position: number): Set<string> {
  const statement = statementAt(engine, text, position)?.text ?? '';
  return new Set(
    tokensOf(engine, statement).flatMap(({ kind, from, to }) => {
      if (kind !== 'word' && kind !== 'name') return [];
      const written = statement.slice(from, to);
      return [(kind === 'name' ? written.slice(1, -1) : written).toLowerCase()];
    }),
  );
}

/** A name as a key of lang-sql's namespace, where a dot would separate two names. */
const key = (name: string) => name.replaceAll('.', '\\.');

export function schemaCompletion(fetchJson: FetchJson, ref: ConnectionRef, engine: Engine): CompletionSource {
  const dialect = DIALECTS[engine];

  /** What a statement that names `named` may speak of: the namespace, and the columns of its tables. */
  async function read(named: Set<string>) {
    const { connected } = (await fetchJson(API_PATHS.explorer)) as ExplorerState;
    if (!connected.some(({ id, project }) => id === ref.id && project === ref.project)) return undefined;
    const schemas = (await fetchJson(explorerPath(API_PATHS.explorerSchemas, ref))) as SchemaInfo[];
    const main = schemas.find((schema) => schema.isDefault) ?? (schemas.length === 1 ? schemas[0] : undefined);
    const isNamed = (name: string) => named.has(name.toLowerCase());
    let left = TABLES_READ;
    const columns: string[] = [];
    const namespace = await Promise.all(
      schemas.map(async (schema) => {
        const { name } = schema;
        if (schema !== main && !isNamed(name)) return [key(name), {}] as const;
        const [tables, views] = await Promise.all([
          fetchJson(explorerPath(API_PATHS.explorerTables, ref, { schema: name })) as Promise<TableInfo[]>,
          fetchJson(explorerPath(API_PATHS.explorerObjects, ref, { schema: name, kind: 'views' })) as Promise<
            SchemaObjects['views']
          >,
        ]);
        const listed = await Promise.all(
          tables.map(async (table) => {
            if (!isNamed(table.name) || left-- <= 0) return [key(table.name), []] as const;
            const path = explorerPath(API_PATHS.explorerTable, ref, { schema: name, table: table.name });
            // One that may not be read keeps only its name.
            const found = await fetchJson(path).then(
              (structure) => (structure as TableStructure).columns.map((column) => column.name),
              () => [],
            );
            columns.push(...found);
            return [key(table.name), found] as const;
          }),
        );
        const seen = views.map((view) => [key(view.name), []] as const);
        return [key(name), Object.fromEntries([...listed, ...seen])] as const;
      }),
    );
    return { namespace: Object.fromEntries(namespace), main: main?.name, columns: [...new Set(columns)] };
  }

  return async (context) => {
    // Asked of the database only where something could be offered.
    if (!context.explicit && !context.matchBefore(/[\w$\u0080-￿.`"[]$/)) return null;
    if (/String|Comment/.test(syntaxTree(context.state).resolveInner(context.pos, -1).name)) return null;
    const found = await read(namedIn(engine, context.state.doc.toString(), context.pos)).catch(() => undefined);
    if (!found) return null;
    const { namespace, main, columns } = found;
    const result = await schemaCompletionSource({ dialect, schema: namespace, defaultSchema: main })(context);
    // After a dot, only what is under the name before it.
    if (!result || context.state.sliceDoc(0, result.from).trimEnd().endsWith('.')) return result;
    const own = await schemaCompletionSource({ dialect, schema: columns })(context);
    return { ...result, options: [...result.options, ...(own?.options ?? [])] };
  };
}
