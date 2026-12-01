import { readFileSync } from 'node:fs';
import { checkServerIdentity, createSecureContext, TLSSocket, type ConnectionOptions } from 'node:tls';
import { safetyOf } from '@agentable/shared';
import type { ServerTarget } from './driver.ts';
import { checkFile } from './file.ts';

/** The content of one of the Connection's PEM files; a throw names the file and what is wrong with it. */
function read(what: string, path: string | undefined): Buffer | undefined {
  if (!path) return undefined;
  try {
    checkFile(path);
    return readFileSync(path);
  } catch (error) {
    throw new Error(`${what} ${path}: ${(error as Error).message}`, { cause: error });
  }
}

/** What Node's TLS is asked to do for the Connection; `false` for none at all. */
function optionsOf(target: ServerTarget): ConnectionOptions | false {
  const { host, tlsCa, tlsCert, tlsKey } = target;
  const { tlsMode } = safetyOf(target);
  if (tlsMode === 'disable') return false;
  const verify = tlsMode === 'verify-ca' || tlsMode === 'verify-full';
  // Without a CA of its own, "verify CA" would accept any publicly issued certificate, for any host.
  if (tlsMode === 'verify-ca' && !tlsCa) throw new Error('verify CA needs a CA certificate');
  if (!tlsCert !== !tlsKey) throw new Error('a client certificate and its key are needed together');
  const options: ConnectionOptions = {
    rejectUnauthorized: verify,
    // Only the verifying modes check against it. Left out, Node's own list of authorities is used.
    ca: verify ? read('CA certificate', tlsCa) : undefined,
    cert: read('client certificate', tlsCert),
    key: read('client key', tlsKey),
    // The host that was asked for: left to itself, Node may check an IP address against 'localhost'.
    checkServerIdentity:
      tlsMode === 'verify-full' ? (_, certificate) => checkServerIdentity(host, certificate) : () => undefined,
  };
  // Here, where it can be caught: mysql2 would throw for a bad file from inside a socket's event.
  createSecureContext(options);
  return options;
}

/**
 * Opens a connection as the Connection's TLS mode says. `declined` tells whether the server offers no TLS:
 * only `prefer` then tries again without it.
 */
export async function withTls<T>(
  target: ServerTarget,
  declined: (error: unknown) => boolean,
  open: (tls: ConnectionOptions | false) => Promise<T>,
): Promise<T> {
  try {
    return await open(optionsOf(target));
  } catch (error) {
    if (safetyOf(target).tlsMode !== 'prefer' || !declined(error)) throw error;
    return open(false);
  }
}

/** The TLS version of a `mysql2` or `pg` client, if its socket is encrypted. Their types leave the socket out. */
export function tlsVersion(client: unknown): string | undefined {
  const { stream } = (client as { connection: { stream: unknown } }).connection;
  return stream instanceof TLSSocket ? (stream.getProtocol() ?? undefined) : undefined;
}
