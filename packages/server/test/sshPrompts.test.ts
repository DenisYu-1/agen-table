import { describe, expect, it } from 'vitest';
import { sshPromptRelay } from '../src/sshPrompts.ts';

describe('SSH prompt relay', () => {
  it('shows a secret prompt and hands the answer to whoever asked', async () => {
    const relay = sshPromptRelay();
    const asked = relay.secret('Enter PIN for key: ', new AbortController().signal);
    const prompt = relay.current()!;
    expect(prompt).toMatchObject({ kind: 'secret', text: 'Enter PIN for key: ' });
    expect(relay.answer(prompt.id, '1234')).toBe(true);
    await expect(asked).resolves.toBe('1234');
    expect(relay.current()).toBeUndefined();
  });

  it('answers undefined when the user gives up', async () => {
    const relay = sshPromptRelay();
    const asked = relay.secret('PIN: ', new AbortController().signal);
    relay.answer(relay.current()!.id, undefined);
    await expect(asked).resolves.toBeUndefined();
  });

  it('withdraws a prompt whose asker went away', async () => {
    const relay = sshPromptRelay();
    const gone = new AbortController();
    const asked = relay.secret('PIN: ', gone.signal);
    gone.abort();
    await expect(asked).resolves.toBeUndefined();
    expect(relay.current()).toBeUndefined();
  });

  it('shows a touch notice until it ends', () => {
    const relay = sshPromptRelay();
    const end = relay.notice('Confirm user presence for key');
    expect(relay.current()).toMatchObject({ kind: 'touch' });
    end();
    expect(relay.current()).toBeUndefined();
  });

  it('tells a waiting reader when the prompt changes, and not an answer it already has', async () => {
    const relay = sshPromptRelay();
    const waiting = relay.next(undefined, new AbortController().signal, 1000);
    void relay.secret('PIN: ', new AbortController().signal);
    const prompt = (await waiting)!;
    expect(prompt.text).toBe('PIN: ');
    // Showing it already: nothing is new until it goes.
    expect(await relay.next(prompt.id, new AbortController().signal, 30)).toEqual(prompt);
    relay.answer(prompt.id, 'x');
    expect(await relay.next(prompt.id, new AbortController().signal, 30)).toBeUndefined();
  });
});
