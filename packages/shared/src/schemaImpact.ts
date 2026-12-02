/**
 * What applying schema changes does to the table, per Engine: whether it is rebuilt, whether it is locked, and
 * whether data may be lost. Pure, from the same change lists the SQL is made from.
 */
import type { Engine, TableStructure } from './index.ts';
import type { IndexChange } from './indexChanges.ts';
import type { ColumnChange, ColumnDraft } from './schemaChanges.ts';
import { rebuilds } from './sqliteRebuild.ts';

export interface Impact {
  /** `rebuild`: the table's rows are copied. `lock`: writes wait while it runs. `data-loss`: values may be lost or refused. */
  kind: 'rebuild' | 'lock' | 'data-loss';
  /** The column or index it is about. */
  subject: string;
  message: string;
}

/** Whether applying needs the user's extra yes. */
export const losesData = (impacts: readonly Impact[]) => impacts.some(({ kind }) => kind === 'data-loss');

/**
 * Whether statements delete data, read from the SQL alone: a dropped column or table. A table rebuild drops the old
 * table after copying it, which is not a loss. What the SQL does not show (a narrower type) is in the impacts.
 */
export function dropsData(statements: readonly string[]): boolean {
  const rebuilding = statements.some((sql) => /^\s*CREATE\s+TABLE\s+\S*agentable_rebuild_/i.test(sql));
  return statements.some((sql) => /\bDROP\s+COLUMN\b/i.test(sql) || (!rebuilding && /^\s*DROP\s+TABLE\b/i.test(sql)));
}

const INTEGER_RANK: Record<string, number> = {
  tinyint: 1,
  int1: 1,
  smallint: 2,
  int2: 2,
  mediumint: 3,
  int: 4,
  integer: 4,
  int4: 4,
  bigint: 5,
  int8: 5,
};
const TEXT_RANK: Record<string, number> = { tinytext: 1, text: 2, mediumtext: 3, longtext: 4 };
const LENGTH_TYPES = ['varchar', 'char', 'character varying', 'character', 'varbinary', 'binary'];
const FIXED_POINT = ['decimal', 'numeric'];

const parse = (type: string) => {
  const match = /^\s*([a-z][a-z0-9 ]*?)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?(?:\s+unsigned)?\s*$/i.exec(type);
  if (!match) return undefined;
  return { base: match[1]!.toLowerCase(), size: match[2] ? Number(match[2]) : undefined, scale: match[3] ? Number(match[3]) : 0 };
};

/** Whether values of the old type may not fit the new one. Types it does not know are taken as fitting. */
export function narrows(from: string, to: string): boolean {
  const a = parse(from);
  const b = parse(to);
  if (!a || !b) return false;
  if (a.base in INTEGER_RANK && b.base in INTEGER_RANK) return INTEGER_RANK[a.base]! > INTEGER_RANK[b.base]!;
  if (a.base in TEXT_RANK && b.base in TEXT_RANK) return TEXT_RANK[a.base]! > TEXT_RANK[b.base]!;
  if (a.base in TEXT_RANK && LENGTH_TYPES.includes(b.base)) return true;
  if (LENGTH_TYPES.includes(a.base) && LENGTH_TYPES.includes(b.base) && a.size !== undefined && b.size !== undefined)
    return a.size > b.size;
  if (FIXED_POINT.includes(a.base) && FIXED_POINT.includes(b.base)) {
    if (a.size === undefined) return b.size !== undefined;
    if (b.size === undefined) return false;
    return a.scale > b.scale || a.size - a.scale > b.size - b.scale;
  }
  return false;
}

const changed = (engine: Engine, name: string, from: ColumnDraft, to: ColumnDraft): Impact[] => {
  const out: Impact[] = [];
  const typed = from.type.trim().toLowerCase() !== to.type.trim().toLowerCase();
  const stricter = from.nullable && !to.nullable;
  const nullability = from.nullable !== to.nullable;
  const nullWord = to.nullable ? 'NULL' : 'NOT NULL';
  if (engine === 'sqlite') {
    if (typed || nullability) out.push({ kind: 'rebuild', subject: name, message: `Changing ${name} rebuilds the table.` });
  } else if (typed) {
    out.push(
      { kind: 'rebuild', subject: name, message: `Changing the type of ${name} rewrites the table.` },
      { kind: 'lock', subject: name, message: `Changing the type of ${name} blocks writes to the table while it runs.` },
    );
  } else if (nullability) {
    out.push(
      engine === 'postgresql'
        ? { kind: 'lock', subject: name, message: `Changing ${name} to ${nullWord} takes a lock on the table${stricter ? ' and scans every row' : ''}.` }
        : { kind: 'rebuild', subject: name, message: `Changing ${name} to ${nullWord} rebuilds the table.` },
    );
  }
  if (typed && narrows(from.type, to.type))
    out.push({
      kind: 'data-loss',
      subject: name,
      message: `${name} goes from ${from.type} to ${to.type}: values that do not fit may be cut off or refused.`,
    });
  if (stricter)
    out.push({
      kind: 'data-loss',
      subject: name,
      message: `${name} becomes NOT NULL: rows that hold NULL make it fail, or become a default value.`,
    });
  return out;
};

const columnImpacts = (engine: Engine, change: ColumnChange, structure?: TableStructure): Impact[] => {
  switch (change.kind) {
    case 'add':
      // SQLite cannot ALTER in a NOT NULL column without a default: the table is rebuilt.
      return engine === 'sqlite' && rebuilds(engine, [change], structure)
        ? [{ kind: 'rebuild', subject: change.column.name, message: `Adding ${change.column.name} rebuilds the table.` }]
        : [];
    case 'drop':
      return [
        ...(engine === 'postgresql' || (engine === 'sqlite' && structure !== undefined && !rebuilds(engine, [change], structure))
          ? []
          : [{ kind: 'rebuild' as const, subject: change.name, message: `Dropping ${change.name} rebuilds the table.` }]),
        { kind: 'data-loss', subject: change.name, message: `Dropping ${change.name} deletes its values in every row.` },
      ];
    case 'change':
      return changed(engine, change.name, change.from, change.to);
    default:
      return [];
  }
};

/** The impact of the changes on one Engine, column changes first. */
export function impactOf(
  engine: Engine,
  columns: readonly ColumnChange[],
  indexes: readonly IndexChange[],
  /** With it, SQLite says a rebuild only for the changes it cannot make with `ALTER TABLE`. */
  structure?: TableStructure,
): Impact[] {
  return [
    ...columns.flatMap((change) => columnImpacts(engine, change, structure)),
    ...indexes.flatMap((change): Impact[] =>
      change.kind === 'add' && engine === 'postgresql'
        ? [{ kind: 'lock', subject: change.index.name, message: `Creating ${change.index.name} blocks writes to the table while it is built.` }]
        : [],
    ),
  ];
}
