import { connect as openSocket, isIP } from 'node:net';
import { createConnection, type RowDataPacket, type SslOptions } from 'mysql2/promise';
import type { Driver, ServerTarget } from './driver.ts';
import { tlsVersion, withTls } from './tls.ts';

/**
 * mysql2 gives Node no host name for an IP address, and Node would then check the certificate against
 * 'localhost'. It falls back to the name noted on the socket, which `net` notes only for host names.
 */
const socketNamed = (host: string, port: number) => () => Object.assign(openSocket(port, host), { _host: host });

/** MySQL and MariaDB, which speak the same protocol. */
export const mysql: Driver<ServerTarget> = {
  // A MySQL schema is a database, not a level inside one.
  capabilities: { schemas: false, triggers: true, events: true, routines: true, grants: true, tls: true, ssh: true },
  async connect(target, { password, timeoutMs, stream }) {
    const { host, port, user, database } = target;
    const options = { host, port, user, database, password, connectTimeout: timeoutMs };
    const connection = await withTls(
      target,
      (error) => (error as { code?: string }).code === 'HANDSHAKE_NO_SSL_SUPPORT',
      async (tls) => {
        // mysql2 has its own switch for the host name check, and ignores `checkServerIdentity`.
        const verifyIdentity = target.tlsMode === 'verify-full';
        const named = verifyIdentity && isIP(host) !== 0;
        const through = await stream?.();
        // See `socketNamed`.
        if (through && named) Object.assign(through, { _host: host });
        return createConnection({
          ...options,
          // Its types name fewer of Node's options than it passes on.
          ssl: tls ? ({ ...tls, verifyIdentity } as SslOptions) : undefined,
          ...(through ? { stream: () => through } : named && { stream: socketNamed(host, port) }),
        });
      },
    );
    // A connection lost later fails the next question; without a listener it would end the process.
    connection.on('error', () => {});
    let broken = false;
    return {
      tls: tlsVersion(connection),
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
