import { safetyOf, type ConnectionInput } from '@agentable/shared';
import { classify } from '@agentable/shared/sql';
import type { Driver } from './driver.ts';

/** The Driver, refusing on a Read-only connection every statement that is not a single read. */
export function guarded<Target extends ConnectionInput>(driver: Driver<Target>): Driver<Target> {
  return {
    capabilities: driver.capabilities,
    async connect(target, options) {
      const session = await driver.connect(target, options);
      if (!safetyOf(target).readOnly) return session;
      const only =
        <T>(ask: (sql: string) => Promise<T>) =>
        async (sql: string): Promise<T> => {
          if (classify(target.engine, sql) !== 'read') {
            throw new Error('This connection is read only; only a single statement that reads is allowed');
          }
          return ask(sql);
        };
      return { ...session, query: only(session.query), run: only(session.run), explain: only(session.explain) };
    },
  };
}
