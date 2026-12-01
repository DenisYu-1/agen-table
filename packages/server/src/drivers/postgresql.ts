import type { Duplex } from 'node:stream';
import type { ConnectionOptions } from 'node:tls';
import pg from 'pg';
import type { Driver, ServerTarget } from './driver.ts';
import { tlsVersion, withTls } from './tls.ts';

/** pg connects whatever stream it is given, as it would a socket; this one is connected already. */
const asSocket = (stream: Duplex) =>
  Object.assign(stream, {
    connect: () => process.nextTick(() => stream.emit('connect')),
    setNoDelay: () => {},
    setKeepAlive: () => {},
    ref: () => {},
    unref: () => {},
  });

export const postgresql: Driver<ServerTarget> = {
  capabilities: { schemas: true, triggers: true, events: false, routines: true, grants: true, tls: true, ssh: true },
  async connect(target, { password, timeoutMs, stream }) {
    const { host, port, user, database } = target;
    const open = async (tls: ConnectionOptions | false) => {
      const through = stream && asSocket(await stream());
      const client = new pg.Client({
        ...(through && { stream: () => through }),
        host,
        port,
        user,
        database,
        // Asked for by the server only. Given any other way, an empty one makes pg read PGPASSWORD and ~/.pgpass.
        password: () => {
          if (!password) throw new Error('the server asks for a password, and none was typed');
          return password;
        },
        // Always said: left out, pg would take PGSSLMODE.
        ssl: tls,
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
      return client;
    };
    // pg gives this refusal no code.
    const declined = (error: unknown) => (error as Error).message === 'The server does not support SSL connections';
    const client = await withTls(target, declined, open);
    return {
      tls: tlsVersion(client),
      serverVersion: async () => String((await client.query('SHOW server_version')).rows[0].server_version),
      close: () => client.end(),
    };
  },
};
