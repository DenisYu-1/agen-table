import {
  API_PATHS,
  safetyOf,
  type ConnectionRef,
  type Engine,
  type SchemaApplyRequest,
  type SchemaApplyResult,
  type WritesToConfirm,
} from '@agentable/shared';
import { dropsData } from '@agentable/shared/schemaImpact';
import type { FastifyInstance } from 'fastify';
import { unapproved, type ConfirmTarget } from './confirmation.ts';
import type { Session } from './drivers/driver.ts';
import { httpError } from './jsonFile.ts';

/**
 * Runs the statements that change a table's structure, in order, in one transaction. Where the Engine cannot
 * undo a statement (MySQL and MariaDB commit each `ALTER` as it runs) those before the failed one stand.
 */
export async function applySchema(
  engine: Engine,
  session: Session,
  request: Pick<SchemaApplyRequest, 'schema' | 'table' | 'statements' | 'confirmed' | 'losesData' | 'confirmedLoss'>,
  readOnly: boolean,
  /** The Connection, for its Confirm writes; without it nothing is asked. */
  target?: ConfirmTarget,
): Promise<SchemaApplyResult> {
  const { schema, table, statements } = request;
  if (readOnly) return { failure: { message: 'The connection is Read-only, so its tables cannot be changed' } };
  if (!statements.length) return { failure: { message: 'There are no changes to apply' } };
  // Held here and not only in the client: a request that loses data must say the user agreed.
  if ((request.losesData || dropsData(statements)) && !request.confirmedLoss) {
    return { failure: { message: 'These changes lose data, and the request does not say the user agreed to lose it' } };
  }
  if (target) {
    const { confirmWrites, tier } = safetyOf(target);
    const unasked = unapproved(
      engine,
      statements,
      { confirmWrites, manual: false, inTransaction: false },
      [target.name, tier, schema, table],
      statements.join('\n'),
      request.confirmed,
    );
    if (unasked) {
      let from = 0;
      const places = statements.map((statement) => {
        const place = { from, to: from + statement.length };
        from = place.to + 1;
        return place;
      });
      const confirm: WritesToConfirm = {
        connection: target.name,
        tier,
        statements: unasked.asked.map(({ index, noWhere }) => ({ ...places[index]!, ...(noWhere && { noWhere }) })),
        approval: unasked.approval,
      };
      return { confirm };
    }
  }
  const outcome = await session.apply(statements.map((sql) => ({ sql, params: [] })));
  if (outcome.done) return { applied: true };
  const mysqlLike = engine === 'mysql' || engine === 'mariadb';
  const message = 'error' in outcome ? outcome.error : 'A statement did not do what it must';
  const kept = mysqlLike && outcome.at > 0 ? ' The earlier statements were applied: MySQL cannot undo a schema change.' : '';
  return { failure: { message: message + kept, statement: outcome.at } };
}

/** `POST /api/schema/apply`: runs the SQL that changes a table's structure. */
export function schemaRoutes(
  app: FastifyInstance,
  sessionOf: (ref: ConnectionRef) => {
    session: Session;
    engine: Engine;
    readOnly: boolean;
    target?: ConfirmTarget;
    forget: () => void;
  },
) {
  const text = { type: 'string' };
  app.post<{ Body: SchemaApplyRequest }>(
    API_PATHS.schemaApply,
    {
      schema: {
        body: {
          type: 'object',
          required: ['id', 'schema', 'table', 'statements'],
          properties: {
            id: text,
            project: text,
            schema: text,
            table: text,
            confirmed: text,
            losesData: { type: 'boolean' },
            confirmedLoss: { type: 'boolean' },
            statements: { type: 'array', items: text },
          },
        },
      },
    },
    async (req): Promise<SchemaApplyResult> => {
      const { id, project } = req.body;
      const { session, engine, readOnly, target, forget } = sessionOf({ id, ...(project !== undefined && { project }) });
      if (session.lost()) throw httpError(409, 'Not connected');
      const result = await applySchema(engine, session, req.body, readOnly, target);
      // Whatever ran, the structure may no longer be what was read.
      if (result.applied || result.failure?.statement !== undefined) forget();
      return result;
    },
  );
}
