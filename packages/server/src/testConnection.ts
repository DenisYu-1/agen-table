import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { connect } from 'node:net';
import type { ConnectionInput, SshAuth, TestConnectionResult, TestStep, TestStepId } from '@agentable/shared';
import type { Session } from './drivers/driver.ts';
import { inTime, reason, SIGN_IN_TIMEOUT_MS as TIMEOUT_MS, type Link } from './openSession.ts';
import { HostKeyError } from './ssh.ts';

/** A step and what runs it; the text it returns is what it found. */
type Run = [TestStepId, () => Promise<string | undefined>, unlimited?: boolean];

/** Opens a TCP connection and drops it: whether anything listens there, before the Engine's protocol. */
async function reach(host: string, port: number) {
  const socket = connect({ host, port });
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } finally {
    socket.destroy();
  }
}

const SIGNED_IN_WITH: Record<SshAuth, string> = { key: 'key file', agent: 'SSH agent', password: 'password', system: 'system ssh' };

/**
 * Tries the Connection step by step, up to the first that fails. Nothing is kept here; the session and a
 * tunnel are closed again.
 */
export async function testConnection(target: ConnectionInput, link: Link): Promise<TestConnectionResult> {
  let session: Session | undefined;
  const server = target.engine === 'sqlite' ? undefined : target;
  const { openTunnel, through } = link;
  // The test's own question is limited like its signing in.
  const open = async () => void (session = await link.signIn(TIMEOUT_MS));

  const resolve = async (host: string) =>
    (await lookup(host, { all: true })).map(({ address }) => address).join(', ');
  const runs: Run[] = [];
  if (!server) runs.push(['open', async () => void (await open())]);
  else {
    // An alias of `ssh` is no host name: `ssh` resolves it, and the tunnel step shows if it can.
    if (server.sshAuth !== 'system') runs.push(['resolve', () => resolve(server.sshHost ?? server.host)]);
    if (openTunnel) {
      // The system `ssh` waits for the user, whose time is not part of it; it limits itself otherwise.
      runs.push([
        'tunnel',
        async () => (await openTunnel(), `signed in with ${SIGNED_IN_WITH[server.sshAuth!]}`),
        server.sshAuth === 'system',
      ]);
    }
    runs.push([
      'reach',
      async () => {
        if (!through) return void (await reach(server.host, server.port));
        const stream = await through();
        // Destroyed on purpose: a stream made of a process says so with an error nobody waits for.
        stream.on('error', () => {});
        stream.destroy();
      },
    ]);
    runs.push(['signIn', async () => (await open(), session!.tls ?? 'not encrypted')]);
  }
  runs.push(['version', () => session!.serverVersion()]);

  const steps: TestStep[] = [];
  let hostKey: TestConnectionResult['hostKey'];
  let failed = false;
  for (const [id, run, unlimited] of runs) {
    if (failed) {
      steps.push({ id, status: 'skipped' });
      continue;
    }
    const started = Date.now();
    try {
      // The Drivers give up by themselves; this is for what has no timeout of its own, such as a DNS lookup.
      const detail = await (unlimited ? run() : inTime(run(), TIMEOUT_MS + 1000));
      steps.push({ id, status: 'ok', ...(detail !== undefined && { detail }) });
    } catch (error) {
      failed = true;
      // Each library words its timeout its own way.
      const timedOut = !unlimited && Date.now() - started >= TIMEOUT_MS - 100;
      const detail = timedOut ? `no answer within ${TIMEOUT_MS / 1000} seconds` : reason(error);
      steps.push({ id, status: 'failed', detail });
      if (error instanceof HostKeyError) hostKey = error.hostKey;
    }
  }
  // Not waited for: the result does not depend on how the goodbye goes.
  void link.close();
  return { steps, ...(hostKey && { hostKey }) };
}
