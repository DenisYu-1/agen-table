import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { SshPrompt } from '@agentable/shared';

/** What the system `ssh` can ask of the user while it signs in. */
export interface SshPrompts {
  /** A PIN, passphrase or password: the answer, or `undefined` when the user gave up or `signal` aborted. */
  secret(text: string, signal: AbortSignal): Promise<string | undefined>;
  /** A notice, such as to touch a key; the returned function ends it. */
  notice(text: string): () => void;
}

interface Pending extends SshPrompt {
  settle?: (answer: string | undefined) => void;
}

/**
 * The prompts that are waiting on the user, for the connect dialog to read and answer. Nothing is kept once a
 * prompt ends: an answer passes through to `ssh` and is not stored.
 */
export function sshPromptRelay() {
  const pending: Pending[] = [];
  const changes = new EventEmitter();
  changes.setMaxListeners(0);
  const remove = (prompt: Pending) => {
    const at = pending.indexOf(prompt);
    if (at < 0) return false;
    pending.splice(at, 1);
    changes.emit('change');
    return true;
  };
  const add = (prompt: Pending) => {
    pending.push(prompt);
    changes.emit('change');
  };
  const current = (): SshPrompt | undefined => {
    const [first] = pending;
    return first && { id: first.id, kind: first.kind, text: first.text };
  };

  return {
    current,
    secret(text: string, signal: AbortSignal): Promise<string | undefined> {
      if (signal.aborted) return Promise.resolve(undefined);
      return new Promise((resolve) => {
        const prompt: Pending = { id: randomUUID(), kind: 'secret', text };
        const done = (answer: string | undefined) => {
          signal.removeEventListener('abort', onAbort);
          remove(prompt);
          resolve(answer);
        };
        const onAbort = () => done(undefined);
        prompt.settle = done;
        signal.addEventListener('abort', onAbort);
        add(prompt);
      });
    },
    notice(text: string): () => void {
      const prompt: Pending = { id: randomUUID(), kind: 'touch', text };
      add(prompt);
      return () => void remove(prompt);
    },
    /** Answers a secret prompt, or with no answer gives it up. False when there is no such prompt. */
    answer(id: string, answer: string | undefined): boolean {
      const prompt = pending.find((one) => one.id === id && one.settle);
      if (!prompt) return false;
      prompt.settle!(answer);
      return true;
    },
    /** The prompt, once it is not the one with id `shown`, or what there is after `ms` or when `signal` aborts. */
    async next(shown: string | undefined, signal: AbortSignal, ms: number): Promise<SshPrompt | undefined> {
      if (current()?.id !== shown || signal.aborted) return current();
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          changes.off('change', finish);
          signal.removeEventListener('abort', finish);
          resolve();
        };
        const timer = setTimeout(finish, ms);
        changes.on('change', finish);
        signal.addEventListener('abort', finish);
      });
      return current();
    },
  } satisfies SshPrompts & Record<string, unknown>;
}

export type SshPromptRelay = ReturnType<typeof sshPromptRelay>;
