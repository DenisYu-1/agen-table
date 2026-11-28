import pg from 'pg';
import type { Driver, ServerTarget } from './driver.ts';

export const postgresql: Driver<ServerTarget> = {
  capabilities: { schemas: true, triggers: true, events: false, routines: true, grants: true, tls: true, ssh: true },
  async connect({ host, port, user, database }, { password, timeoutMs }) {
    const client = new pg.Client({
      host,
      port,
      user,
      database,
      // Asked for by the server only. Given any other way, an empty one makes pg read PGPASSWORD and ~/.pgpass.
      password: () => {
        if (!password) throw new Error('the server asks for a password, and none was typed');
        return password;
      },
      // TLS modes are not built yet; left out, pg would take PGSSLMODE.
      ssl: false,
      connectionTimeoutMillis: timeoutMs,
      query_timeout: timeoutMs,
    });
    // A connection lost later fails the next question; without a listener it would end the process.
    client.on('error', () => {});
    try {
      await client.connect();
    } catch (error) {
      void client.end().catch(() => {});
      throw error;
    }
    return {
      serverVersion: async () => String((await client.query('SHOW server_version')).rows[0].server_version),
      close: () => client.end(),
    };
  },
};
