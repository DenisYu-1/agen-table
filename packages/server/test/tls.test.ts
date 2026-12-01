import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, TOKEN_HEADER, type TestStep } from '@agentable/shared';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { SERVERS, testCertificates } from '../../../test/engines.ts';
import { createHandler, type Handler } from '../src/index.ts';

type ServerEngine = keyof typeof SERVERS;

let root: string;
let certificates: ReturnType<typeof testCertificates>;
let handler: Handler;
const server = createServer((req, res) => handler(req, res));

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'agentable-tls-'));
  certificates = testCertificates(root);
  handler = createHandler({
    token: 'secret',
    dataDir: join(root, 'data'),
    homeDir: root,
    store: { id: 'test', label: 'Test', projectFolder: '.test' },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  server.close();
  await handler.close();
  rmSync(root, { recursive: true, force: true });
});

/** Test connection to the engine, with the fields in `change` on top of its administrator's. */
async function signIn(engine: ServerEngine, change: object): Promise<TestStep> {
  const { password, ...target } = SERVERS[engine];
  const database = engine === 'postgresql' ? 'postgres' : undefined;
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${API_PATHS.testConnection}`, {
    method: 'POST',
    headers: { [TOKEN_HEADER]: 'secret', 'content-type': 'application/json' },
    body: JSON.stringify({ connection: { engine, ...target, database, ...change }, password }),
  });
  const { steps } = (await res.json()) as { steps: TestStep[] };
  return steps.find((step) => step.id === 'signIn')!;
}

const encrypted = { status: 'ok', detail: expect.stringMatching(/^TLSv1\./) };
const unencrypted = { status: 'ok', detail: 'not encrypted' };

describe.each(['mysql', 'mariadb', 'postgresql'] as const)('TLS on %s', (engine) => {
  it('encrypts with require and prefer, and not with disable', async () => {
    expect(await signIn(engine, { tlsMode: 'require' })).toMatchObject(encrypted);
    expect(await signIn(engine, { tlsMode: 'prefer' })).toMatchObject(encrypted);
    expect(await signIn(engine, { tlsMode: 'disable' })).toMatchObject(unencrypted);
  });

  it('prefers TLS when no mode is said', async () => {
    expect(await signIn(engine, {})).toMatchObject(encrypted);
  });

  it("takes the Tier's mode when none is said: verify full for staging and production", async () => {
    // The test engines' certificates are from no well known authority, so only a check can fail.
    const untrusted = { status: 'failed', detail: expect.stringMatching(/certificate|self.signed/i) };
    for (const tier of ['staging', 'production']) {
      expect(await signIn(engine, { tier })).toMatchObject(untrusted);
      expect(await signIn(engine, { tier, tlsCa: certificates.ca })).toMatchObject(encrypted);
      expect(await signIn(engine, { tier, tlsMode: 'prefer' })).toMatchObject(encrypted);
    }
    expect(await signIn(engine, { tier: 'test' })).toMatchObject(encrypted);
  });
});

/**
 * The engine as seen through someone in the middle who takes its offer of TLS away; everything else goes
 * through unchanged. Answers the port to reach it on.
 */
async function withoutTls(engine: ServerEngine): Promise<number> {
  const sockets: Socket[] = [];
  const proxy = createTcpServer((client) => {
    const upstream = connect(SERVERS[engine].port, SERVERS[engine].host);
    sockets.push(client, upstream);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    if (engine === 'postgresql') {
      client.once('data', (data) => {
        // An SSLRequest is answered here, with "no"; anything else is already the sign in.
        if (data.length === 8 && data.readUInt32BE(4) === 80877103) client.write('N');
        else upstream.write(data);
        client.pipe(upstream);
      });
      upstream.pipe(client);
    } else {
      upstream.once('data', (greeting) => {
        // After the header: protocol version, server version and its NUL, thread id, auth data, filler.
        const flags = greeting.indexOf(0, 5) + 1 + 4 + 8 + 1;
        greeting.writeUInt16LE(greeting.readUInt16LE(flags) & ~0x0800, flags);
        client.write(greeting);
        upstream.pipe(client);
      });
      client.pipe(upstream);
    }
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    sockets.forEach((socket) => socket.destroy());
    proxy.close();
  });
  return (proxy.address() as AddressInfo).port;
}

const refused = (detail: RegExp) => ({ status: 'failed', detail: expect.stringMatching(detail) });

describe.each(['mysql', 'mariadb', 'postgresql'] as const)('a %s server that offers no TLS', (engine) => {
  it('is used unencrypted by prefer', async () => {
    const port = await withoutTls(engine);
    expect(await signIn(engine, { port, tlsMode: 'prefer' })).toMatchObject(unencrypted);
  });

  it.each(['require', 'verify-ca', 'verify-full'])('is refused by %s', async (tlsMode) => {
    const port = await withoutTls(engine);
    expect(await signIn(engine, { port, tlsMode, tlsCa: certificates.ca })).toMatchObject(
      refused(/does not support (SSL|secure) connection/i),
    );
  });
});

describe.each(['mysql', 'mariadb', 'postgresql'] as const)('certificate checks on %s', (engine) => {
  const untrusted = refused(/certificate|self.signed/i);

  it('verify CA accepts the right CA, under any host name', async () => {
    const asked = { tlsMode: 'verify-ca', tlsCa: certificates.ca };
    expect(await signIn(engine, asked)).toMatchObject(encrypted);
    expect(await signIn(engine, { ...asked, host: 'localhost' })).toMatchObject(encrypted);
  });

  it.each(['verify-ca', 'verify-full'])('%s rejects an unknown CA', async (tlsMode) => {
    // After a good sign in, so that nothing remembered from it can stand in for the check.
    expect(await signIn(engine, { tlsMode, tlsCa: certificates.ca })).toMatchObject(encrypted);
    expect(await signIn(engine, { tlsMode, tlsCa: certificates.otherCa })).toMatchObject(untrusted);
  });

  it('verify full accepts the right host name and rejects a wrong one', async () => {
    const asked = { tlsMode: 'verify-full', tlsCa: certificates.ca };
    expect(await signIn(engine, asked)).toMatchObject(encrypted);
    expect(await signIn(engine, { ...asked, host: 'localhost' })).toMatchObject(refused(/altnames|localhost/));
  });

  it('without a CA, verify full trusts only well known authorities and verify CA is not tried', async () => {
    expect(await signIn(engine, { tlsMode: 'verify-full' })).toMatchObject(untrusted);
    expect(await signIn(engine, { tlsMode: 'verify-ca' })).toMatchObject(refused(/needs a CA certificate/));
  });

  it('sends the client certificate where one is asked for', async () => {
    // PostgreSQL would otherwise want a database named like the user.
    const database = engine === 'postgresql' ? 'postgres' : undefined;
    const asked = { user: 'agentable_cert', database, tlsMode: 'require' };
    expect(await signIn(engine, asked)).toMatchObject({ status: 'failed' });
    const identity = { tlsCert: certificates.cert, tlsKey: certificates.key };
    expect(await signIn(engine, { ...asked, ...identity })).toMatchObject(encrypted);
  });

  it('says which file is wrong, and does not try without it', async () => {
    const identity = { tlsCert: certificates.cert, tlsKey: certificates.key };
    const missing = join(root, 'missing.pem');
    expect(await signIn(engine, { tlsMode: 'verify-ca', tlsCa: missing })).toMatchObject(
      refused(/CA certificate .*missing\.pem: there is no such file/),
    );
    expect(await signIn(engine, { ...identity, tlsKey: 'client.key' })).toMatchObject(refused(/must be absolute/));
    expect(await signIn(engine, { tlsCert: certificates.cert })).toMatchObject(refused(/needed together/));
    const notes = join(root, 'notes.txt');
    writeFileSync(notes, 'not a certificate');
    expect(await signIn(engine, { ...identity, tlsCert: notes })).toMatchObject({ status: 'failed' });
  });
});
