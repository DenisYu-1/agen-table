import { safetyOf, type Engine } from '@agentable/shared';
import { toConfirm } from '@agentable/shared/sql';
import { createHash } from 'node:crypto';

/** A Connection as far as its Confirm writes goes. */
export type ConfirmTarget = Parameters<typeof safetyOf>[0] & { name: string };

/**
 * What the user has to confirm before statements run, if anything: nothing if no statement asks for it, or if
 * they have agreed to exactly this. The `approval` is bound to who and what is run (`identity`, the statements'
 * `sql`, and which of them ask), so that agreeing to one run does not agree to another.
 */
export function unapproved(
  engine: Engine,
  texts: string[],
  state: Parameters<typeof toConfirm>[2],
  identity: unknown[],
  sql: string,
  confirmed: unknown,
) {
  const asked = toConfirm(engine, texts, state);
  if (!asked.length) return undefined;
  const approval = createHash('sha256')
    .update(JSON.stringify([...identity, sql, asked]))
    .digest('base64url');
  return confirmed === approval ? undefined : { asked, approval };
}
