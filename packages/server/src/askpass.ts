import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import type { SshPrompts } from './sshPrompts.ts';

/**
 * What `ssh` runs to ask. A yes/no question (`SSH_ASKPASS_PROMPT=confirm`, such as to trust a host key) is
 * refused: that trust is the user's `known_hosts`. A notice (`none`) stays until `ssh` ends it; anything else is
 * a secret, relayed to the server through the socket and answered from there.
 */
const HELPER = `const net = require('net');
const kind = process.env.SSH_ASKPASS_PROMPT;
if (kind === 'confirm') process.exit(1);
const socket = net.connect(process.env.AGENTABLE_ASKPASS_SOCKET);
const notice = kind === 'none';
let buffer = '';
socket.on('error', () => process.exit(1));
socket.on('close', () => process.exit(notice ? 0 : 1));
socket.on('connect', () => socket.write(JSON.stringify({ kind: notice ? 'notice' : 'secret', text: process.argv[2] || '' }) + '\\n'));
socket.on('data', (data) => {
  buffer += data;
  const end = buffer.indexOf('\\n');
  if (end < 0) return;
  const reply = JSON.parse(buffer.slice(0, end));
  if (typeof reply.answer !== 'string') process.exit(1);
  process.stdout.write(reply.answer + '\\n', () => process.exit(0));
});
`;

const quoted = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** Writes the askpass into `folder`; the paths of its executable and of the socket it talks to. */
export function installAskpass(folder: string): {
  script: string;
  socket: string;
} {
  const helper = join(folder, 'askpass.cjs');
  const script = join(folder, 'askpass');
  writeFileSync(helper, HELPER);
  // In the Desktop app `execPath` is Electron, which runs a script as Node when told to.
  writeFileSync(script, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quoted(process.execPath)} ${quoted(helper)} "$@"\n`, {
    mode: 0o700,
  });
  return { script, socket: join(folder, 'a') };
}

export interface AskpassHooks {
  prompts?: SshPrompts;
  /** Aborted, it ends every question that is open. */
  closed: AbortSignal;
  /** The user gave up on a secret. */
  onCancel(): void;
  /** Told +1 when the user is being waited for, and -1 when that ends. */
  asking(change: 1 | -1): void;
}

/** Listens for what the askpass relays, and answers from `prompts`. */
export function serveAskpass(socketPath: string, { prompts, closed, onCancel, asking }: AskpassHooks): Server {
  const server = createServer((connection) => {
    let buffer = '';
    let ended = false;
    const connectionEnded = new AbortController();
    const close = () => {
      if (ended) return;
      ended = true;
      connectionEnded.abort();
    };
    connection.on('error', close);
    connection.on('close', close);
    connection.on('data', (data) => {
      buffer += data;
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const { kind, text } = JSON.parse(buffer.slice(0, end)) as {
        kind: 'secret' | 'notice';
        text: string;
      };
      buffer = '';
      asking(1);
      if (kind === 'notice') {
        const stop = prompts?.notice(text);
        connectionEnded.signal.addEventListener('abort', () => (stop?.(), asking(-1)));
        return;
      }
      const signal = AbortSignal.any([connectionEnded.signal, closed]);
      void (prompts?.secret(text, signal) ?? Promise.resolve(undefined)).then((answer) => {
        asking(-1);
        if (answer === undefined) {
          if (!signal.aborted) onCancel();
          connection.end(JSON.stringify({ cancel: true }) + '\n');
        } else connection.end(JSON.stringify({ answer }) + '\n');
      });
    });
  });
  server.listen(socketPath);
  closed.addEventListener('abort', () => server.close(), { once: true });
  return server;
}
