import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { API_PATHS, TOKEN_HEADER, type AppInfo } from '@agentable/shared';
import Fastify from 'fastify';
import { version } from '../../../package.json' with { type: 'json' };

export interface HandlerOptions {
  token: string;
}

export interface Handler {
  (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void): void;
  close(): Promise<void>;
}

const API_PREFIX = '/api/';

export function createHandler({ token }: HandlerOptions): Handler {
  if (!token) throw new Error('createHandler needs a token');
  const expected = Buffer.from(token);

  const app = Fastify();
  app.addHook('onRequest', async (req, reply) => {
    const given = Buffer.from(String(req.headers[TOKEN_HEADER] ?? ''));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    // The page this server serves is the only Origin allowed. Taken from the socket, not from Host,
    // which a rebound DNS name controls. A same-origin GET carries no Origin at all.
    const { origin } = req.headers;
    if (origin !== undefined && origin !== `http://127.0.0.1:${req.socket.localPort}`) {
      return reply.code(403).send({ error: 'forbidden origin' });
    }
  });
  app.get(API_PATHS.info, async (): Promise<AppInfo> => ({ name: 'Agentable', version }));
  const ready = app.ready();

  const handle = (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void) => {
    if (!req.url?.startsWith(API_PREFIX)) {
      if (next) return next();
      res.writeHead(404).end();
      return;
    }
    void ready.then(() => app.routing(req, res), next);
  };
  return Object.assign(handle, { close: async () => app.close() });
}
