import { API_PATHS, type ConnectResult } from '@agentable/shared';
import { describe, expect, it } from 'vitest';
import { connectAgain, isNotConnected, LOST_TRANSACTION } from '../src/reconnect.ts';

const ref = { id: 'shop', project: '/work' };

describe('telling that a Connection is not connected', () => {
  it('knows the server answer of a session that is gone', () => {
    expect(isNotConnected(new Error('Not connected'))).toBe(true);
    expect(isNotConnected(new Error('Table not found'))).toBe(false);
    expect(isNotConnected('Not connected')).toBe(false);
  });
});

describe('connecting again', () => {
  const answering = (result: ConnectResult | Error) => {
    const sent: unknown[] = [];
    const fetchJson = async (path: string, init?: { method?: string; body?: unknown }) => {
      sent.push([path, init?.method, init?.body]);
      if (result instanceof Error) throw result;
      return result;
    };
    return { fetchJson, sent };
  };

  it('posts what the explorer posts, with the answers given', async () => {
    const { fetchJson, sent } = answering({ connected: { id: 'shop' } as never });
    await connectAgain(fetchJson, ref, { password: 'x', keep: true });
    expect(sent).toEqual([[API_PATHS.explorer, 'POST', { id: 'shop', project: '/work', password: 'x', keep: true }]]);
  });
  it('says connected, and passes on what is to be told of a password', async () => {
    const { fetchJson } = answering({ connected: { id: 'shop' } as never, passwordProblem: 'not kept' });
    expect(await connectAgain(fetchJson, ref, {})).toEqual({ kind: 'connected', warning: 'not kept' });
  });
  it('says what the user is to be asked', async () => {
    const { fetchJson } = answering({ passwordNeeded: 'no password is saved' });
    expect(await connectAgain(fetchJson, ref, {})).toEqual({
      kind: 'asking',
      questions: { passwordNeeded: 'no password is saved' },
    });
  });
  it('says why it failed', async () => {
    const { fetchJson } = answering(new Error('Connection refused'));
    expect(await connectAgain(fetchJson, ref, {})).toEqual({ kind: 'failed', error: 'Connection refused' });
  });
  it('has words for a transaction that went with the connection', () => {
    expect(LOST_TRANSACTION).toBe('Connection was lost; its open transaction was rolled back.');
  });
});
