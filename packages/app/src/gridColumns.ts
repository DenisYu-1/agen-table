/** The columns of the data at the places shown: `places` with the hidden ones left out. */
export const shownPlaces = (places: number[], hidden: ReadonlySet<number>): number[] =>
  places.filter((column) => !hidden.has(column));

/**
 * The column of the data to put a cursor on when `column` may be hidden: itself, else the nearest shown one in the
 * order of `places`, to the right first.
 */
export function nearestShown(places: number[], hidden: ReadonlySet<number>, column: number): number | undefined {
  if (!hidden.has(column)) return column;
  const at = places.indexOf(column);
  for (let distance = 1; distance < places.length; distance++) {
    for (const next of [places[at + distance], places[at - distance]]) {
      if (next !== undefined && !hidden.has(next)) return next;
    }
  }
  return undefined;
}

/** Which of `names` hold `text` as a part, case aside, in their order. */
export function matchingColumns(names: string[], text: string): number[] {
  const wanted = text.trim().toLowerCase();
  return names.flatMap((name, at) => (name.toLowerCase().includes(wanted) ? [at] : []));
}
