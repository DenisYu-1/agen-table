import { API_PATHS, type SshPrompt, type SshPromptState } from '@agentable/shared';
import { useEffect, useState } from 'react';
import type { FetchJson } from '../api.ts';
import { Dialog } from './Dialog.tsx';
import { PasswordDialog } from './PasswordDialog.tsx';

/**
 * Shows what the system `ssh` asks while a connect is under way, wherever that was started: a masked field for a
 * PIN, passphrase or password, answered once and never kept, or a notice to touch the key until `ssh` goes on.
 */
export function SshPromptDialog({ fetchJson }: { fetchJson: FetchJson }) {
  const [prompt, setPrompt] = useState<SshPrompt>();

  useEffect(() => {
    let stopped = false;
    void (async () => {
      let shown: string | undefined;
      while (!stopped) {
        try {
          // Answered once the prompt is another than the one shown: the server holds the request until then.
          const path = shown === undefined ? API_PATHS.sshPrompt : `${API_PATHS.sshPrompt}?shown=${shown}`;
          const state = (await fetchJson(path)) as SshPromptState;
          if (stopped) return;
          shown = state.prompt?.id;
          setPrompt(state.prompt);
        } catch {
          // The server is not answering; there is nothing to ask for.
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [fetchJson]);

  if (!prompt) return null;
  const answer = (text?: string) => {
    setPrompt(undefined);
    // Without an answer the user gave up, and `ssh` is ended. A prompt that is gone already is no error.
    void fetchJson(API_PATHS.sshPrompt, { method: 'POST', body: { id: prompt.id, answer: text } }).catch(() => {});
  };
  if (prompt.kind === 'touch') {
    // Only the FIDO notice is about a key; any other notice is shown as ssh worded it.
    const key = /confirm user presence/i.test(prompt.text);
    return (
      <Dialog key={prompt.id} role="alertdialog" aria-labelledby="ssh-touch" onClose={() => {}}>
        <h2 id="ssh-touch" className="h m-0 text-[20px] wrap-anywhere">
          {key ? 'Touch your YubiKey…' : prompt.text}
        </h2>
        {key && <p className="m-0 wrap-anywhere">{prompt.text}</p>}
      </Dialog>
    );
  }
  return (
    <PasswordDialog
      key={prompt.id}
      title={prompt.text.replace(/:\s*$/, '')}
      why="Asked by ssh on each connect, never stored."
      label="Answer"
      onSubmit={answer}
      onCancel={() => answer()}
    />
  );
}
