import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { connect } from 'node:net';
import type { ConnectionInput, SshAuth, TestConnectionResult, TestStep, TestStepId } from '@agentable/shared';
import type { Session } from './drivers/driver.ts';
import { DRIVERS } from './drivers/index.ts';
import { HostKeyError, openTunnel, type Tunnel, type TunnelOptions } from './ssh.ts';

/** How long each step may take. */
const TIMEOUT_MS = 10_000;

/** A step and what runs it; the text it returns is what it found. */
type Run = [TestStepId, () => Promise<string | undefined>];

async function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(reject, ms)));
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Why a step failed. A host with several addresses fails with one error for all of them, and no message. */
function reason(error: unknown): string {
  if (error instanceof AggregateError) return error.errors.map(reason).join('; ');
  const { message, code } = (error ?? {}) as NodeJS.ErrnoException;
  return message || code || String(error);
}

/** Opens a TCP connection and drops it: whether anything listens there, before the Engine's protocol. */
async function reach(host: string, port: number) {
  const socket = connect({ host, port });
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } finally {
    socket.destroy();
  }
}

const SIGNED_IN_WITH: Record<SshAuth, string> = { key: 'key file', agent: 'SSH agent', password: 'password' };

/** What Test connection needs besides the Connection. */
export interface TestOptions {
  password?: string;
  /** For a tunnel. */
  ssh: Omit<TunnelOptions, 'timeoutMs'>;
}

/**
 * Tries the Connection step by step, up to the first that fails. Nothing is kept, the password least of all;
 * a tunnel is closed again.
 */
export async function testConnection(
  target: ConnectionInput,
  { password, ssh }: TestOptions,
): Promise<TestConnectionResult> {
  const driver = DRIVERS[target.engine];
  let session: Session | undefined;
  let tunnel: Tunnel | undefined;
  const server = target.engine === 'sqlite' ? undefined : target;
  const through = server?.sshHost ? () => tunnel!.open(server.host, server.port) : undefined;
  const open = async () =>
    void (session = await driver.connect(target, { password, timeoutMs: TIMEOUT_MS, stream: through }));

  const resolve = async (host: string) =>
    (await lookup(host, { all: true })).map(({ address }) => address).join(', ');
  const runs: Run[] = [];
  if (!server) runs.push(['open', async () => void (await open())]);
  else {
    runs.push(['resolve', () => resolve(server.sshHost ?? server.host)]);
    if (server.sshHost) {
      runs.push([
        'tunnel',
        async () => {
          tunnel = await openTunnel(server, { ...ssh, timeoutMs: TIMEOUT_MS });
          return `signed in with ${SIGNED_IN_WITH[server.sshAuth!]}`;
        },
      ]);
    }
    runs.push([
      'reach',
      async () => void (through ? (await through()).destroy() : await reach(server.host, server.port)),
    ]);
    runs.push(['signIn', async () => (await open(), session!.tls ?? 'not encrypted')]);
  }
  runs.push(['version', () => session!.serverVersion()]);

  const steps: TestStep[] = [];
  let hostKey: TestConnectionResult['hostKey'];
  let failed = false;
  for (const [id, run] of runs) {
    if (failed) {
      steps.push({ id, status: 'skipped' });
      continue;
    }
    const started = Date.now();
    try {
      // The Drivers give up by themselves; this is for what has no timeout of its own, such as a DNS lookup.
      const detail = await within(run(), TIMEOUT_MS + 1000);
      steps.push({ id, status: 'ok', ...(detail !== undefined && { detail }) });
    } catch (error) {
      failed = true;
      // Each library words its timeout its own way.
      const timedOut = Date.now() - started >= TIMEOUT_MS - 100;
      const detail = timedOut ? `no answer within ${TIMEOUT_MS / 1000} seconds` : reason(error);
      steps.push({ id, status: 'failed', detail });
      if (error instanceof HostKeyError) hostKey = error.hostKey;
    }
  }
  // Not waited for: the result does not depend on how the goodbye goes. The goodbye goes through the tunnel,
  // so that closes after it, or after a moment if the server never answers.
  void within(Promise.resolve(session?.close()), 2000)
    .catch(() => {})
    .finally(() => tunnel?.close());
  return { steps, ...(hostKey && { hostKey }) };
}
