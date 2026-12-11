import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Duplex } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SSH, sshKeys } from '../../../test/engines.ts';
import { openTunnel, type TunnelOptions } from '../src/ssh.ts';
import { knownHostsFile } from '../src/knownHosts.ts';

/** Wait for the first bytes of a stream, or for its end. */
const firstChunk = (stream: Duplex) =>
  new Promise<Buffer>((resolve, reject) => {
    stream.once('data', resolve);
    stream.once('error', reject);
    stream.once('close', () => reject(new Error('closed without an answer')));
  });

/** The PostgreSQL SSLRequest: the server answers `S` or `N`, one byte, to whoever speaks it. */
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

describe.skipIf(process.platform === 'win32')('System ssh tunnel', () => {
  let dir: string;
  let config: string;
  let noKnownHosts: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentable-system-ssh-'));
    const keys = sshKeys(dir);
    const scanned = execFileSync('ssh-keyscan', ['-t', 'ed25519', '-p', String(SSH.port), SSH.host], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const [, type, key] = scanned.split('\n').find((line) => !line.startsWith('#'))!.split(/\s+/);
    const known = join(dir, 'known_hosts');
    // The alias `db` is reached through `jump`: the same server, whose own sshd listens on 2222 inside.
    writeFileSync(known, `[127.0.0.1]:${SSH.port} ${type} ${key}\n[127.0.0.1]:2222 ${type} ${key}\n`);
    const common = `  User ${SSH.user}\n  IdentityFile ${keys.plain}\n  IdentitiesOnly yes\n  StrictHostKeyChecking yes\n`;
    config = join(dir, 'ssh_config');
    writeFileSync(
      config,
      `Host *\n  UserKnownHostsFile ${known}\n  GlobalKnownHostsFile /dev/null\n  ForwardAgent no\n` +
        `Host jump\n  HostName ${SSH.host}\n  Port ${SSH.port}\n${common}` +
        `Host db\n  HostName ${SSH.host}\n  Port 2222\n  ProxyJump jump\n${common}`,
    );
    noKnownHosts = join(dir, 'ssh_config_unknown');
    writeFileSync(
      noKnownHosts,
      `Host *\n  UserKnownHostsFile ${join(dir, 'empty')}\n  GlobalKnownHostsFile /dev/null\n` +
        `Host jump\n  HostName ${SSH.host}\n  Port ${SSH.port}\n${common}`,
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const options = (change: Partial<TunnelOptions> = {}, file = config): TunnelOptions => ({
    timeoutMs: 20000,
    knownHosts: knownHostsFile(join(dir, 'agentable-known-hosts.json')),
    signal: new AbortController().signal,
    sshArgs: ['-F', file],
    ...change,
  });
  const target = (sshHost: string) => ({ name: 'db', engine: 'postgresql', host: 'postgresql', port: 5432, sshHost, sshAuth: 'system' }) as const;
  const sockets = () => readdirSync('/tmp').filter((name) => name.startsWith('agentable-ssh-'));

  it('carries a stream through a ProxyJump alias to what the SSH server reaches', async () => {
    const tunnel = await openTunnel(target('db'), options());
    try {
      const stream = await tunnel.open('postgresql', 5432);
      stream.write(SSL_REQUEST);
      expect(['S', 'N']).toContain((await firstChunk(stream)).toString());
      stream.destroy();
    } finally {
      tunnel.close();
    }
  });

  it('keeps its socket in a short folder, and removes it on close', async () => {
    const before = sockets();
    const tunnel = await openTunnel(target('db'), options());
    const during = sockets().filter((name) => !before.includes(name));
    expect(during).toHaveLength(1);
    tunnel.close();
    await settled(() => expect(sockets().filter((name) => !before.includes(name))).toEqual([]));
  });

  it('kills the master when aborted before it is signed in', async () => {
    const before = sockets();
    const abort = new AbortController();
    const pending = openTunnel(target('db'), options({ signal: abort.signal }));
    abort.abort();
    await expect(pending).rejects.toThrow();
    await settled(() => expect(sockets().filter((name) => !before.includes(name))).toEqual([]));
  });

  it('fails an unknown host key with the hint to connect once in a terminal', async () => {
    await expect(openTunnel(target('jump'), options({}, noKnownHosts))).rejects.toThrow(
      /Host key verification failed[\s\S]*connect once in a terminal first/,
    );
  });

  it('says which ssh it tried when it cannot start', async () => {
    await expect(openTunnel(target('db'), options({ sshPath: '/nonexistent/ssh' }))).rejects.toThrow(/\/nonexistent\/ssh/);
  });

  it('refuses an ssh older than 8.4, naming the version found', async () => {
    const old = join(dir, 'old-ssh');
    writeFileSync(old, '#!/bin/sh\necho "OpenSSH_8.3p1, OpenSSL 1.1.1" >&2\n', { mode: 0o755 });
    await expect(openTunnel(target('db'), options({ sshPath: old }))).rejects.toThrow(/8\.4.*8\.3|8\.3.*8\.4/);
  });

  it('fails a stream to a host the SSH server cannot reach', async () => {
    const before = sockets();
    const tunnel = await openTunnel(target('db'), options());
    try {
      const stream = await tunnel.open('no-such-host.invalid', 5432);
      await expect(firstChunk(stream)).rejects.toThrow();
    } finally {
      tunnel.close();
      await settled(() => expect(sockets().filter((name) => !before.includes(name))).toEqual([]));
    }
  });
});

const settled = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 50 });
