import { createConnection, type RowDataPacket } from 'mysql2/promise';
import type { Driver, ServerTarget } from './driver.ts';

/** MySQL and MariaDB, which speak the same protocol. */
export const mysql: Driver<ServerTarget> = {
  // A MySQL schema is a database, not a level inside one.
  capabilities: { schemas: false, triggers: true, events: true, routines: true, grants: true, tls: true, ssh: true },
  async connect({ host, port, user, database }, { password, timeoutMs }) {
    const connection = await createConnection({ host, port, user, database, password, connectTimeout: timeoutMs });
    // A connection lost later fails the next question; without a listener it would end the process.
    connection.on('error', () => {});
    let broken = false;
    return {
      async serverVersion() {
        try {
          const [rows] = await connection.query<RowDataPacket[]>({
            sql: 'SELECT VERSION() AS version',
            timeout: timeoutMs,
          });
          return String(rows[0]!.version);
        } catch (error) {
          broken = true;
          throw error;
        }
      },
      // A goodbye would wait behind a question the server never answered.
      close: async () => (broken ? connection.destroy() : connection.end()),
    };
  },
};
