import type { Engine } from '@agentable/shared';
import { mysqlLike, quoteName } from '@agentable/shared/sql';

/** The columns whose names hold `typed` (any case): those that start with it first, each group in the given order. */
export function columnSuggestions(names: readonly string[], typed: string): string[] {
  const text = typed.toLowerCase();
  const found = names.filter((name) => name.toLowerCase().includes(text));
  return [...found.filter((name) => name.toLowerCase().startsWith(text)), ...found.filter((name) => !name.toLowerCase().startsWith(text))];
}

/** Words that a column of this name must be quoted for, in every Engine this app speaks to. */
const RESERVED = new Set(
  `all analyse analyze and any array as asc between by case cast check collate column constraint create cross current_date current_time
  current_timestamp default delete desc distinct do else end except exists false fetch for foreign from full group having if in index inner insert
  intersect interval into is join key keys leading left like limit natural not null offset on only or order outer primary range references
  rename right row rows select set show some table then to trailing true union unique update user using values when where window with`.split(/\s+/),
);

/** A column's name as it is written into a WHERE or ORDER BY: quoted for the Engine only where it needs it. */
export function columnText(engine: Engine, name: string): string {
  const plain = mysqlLike(engine) || engine === 'sqlite' ? /^[A-Za-z_][A-Za-z0-9_$]*$/ : /^[a-z_][a-z0-9_$]*$/;
  return plain.test(name) && !RESERVED.has(name.toLowerCase()) ? name : quoteName(engine, name);
}
