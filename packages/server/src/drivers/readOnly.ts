import { safetyOf, type ConnectionInput } from '@agentable/shared';
import { classify } from '@agentable/shared/sql';
import type { Applied, Driver } from './driver.ts';

/** The Driver, refusing on a Read-only connection every statement that is not a single read. */
export function guarded<Target extends ConnectionInput>(driver: Driver<Target>): Driver<Target> {
  return {
    capabilities: driver.capabilities,
    async connect(target, options) {
      const session = await driver.connect(target, options);
      if (!safetyOf(target).readOnly) return session;
      // `more`, `release` and `cancel` take no SQL: they only go on with what passed here.
      const only =
        <T, Rest extends unknown[]>(ask: (sql: string, ...rest: Rest) => Promise<T>) =>
        async (sql: string, ...rest: Rest): Promise<T> => {
          if (classify(target.engine, sql) !== 'read') {
            throw new Error('This connection is read only; only a single statement that reads is allowed');
          }
          return ask(sql, ...rest);
        };
      const refused = async (): Promise<Applied> => ({ done: false, at: 0, error: 'This connection is read only' });
      return {
        ...session,
        query: only(session.query),
        run: only(session.run),
        explain: only(session.explain),
        apply: refused,
      };
    },
  };
}
