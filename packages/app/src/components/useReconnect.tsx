import type { ConnectAnswers, ConnectQuestions } from '@agentable/shared';
import { useRef, useState, type ReactNode } from 'react';
import type { FetchJson } from '../api.ts';
import type { Item } from '../home.ts';
import { connectAgain } from '../reconnect.ts';
import { ConnectQuestionDialogs } from './ConnectQuestionDialogs.tsx';

/**
 * Connects a Connection again, through the explorer's route, asking in the explorer's dialogs. `onConnected`
 * runs once it is connected. `shown`: a dialog in a hidden tab would show nothing and block everything.
 */
export function useReconnect(fetchJson: FetchJson, item: Item | undefined, shown: boolean, onConnected: () => void) {
  const [connecting, setConnecting] = useState(false);
  const [questions, setQuestions] = useState<ConnectQuestions>();
  const [error, setError] = useState<string>();
  /** What the user gave so far, sent again with the next answer. */
  const answers = useRef<ConnectAnswers>({});
  const done = useRef(onConnected);
  done.current = onConnected;

  const connect = async (more: ConnectAnswers = {}) => {
    if (!item) return;
    answers.current = { ...answers.current, ...more };
    setConnecting(true);
    setQuestions(undefined);
    setError(undefined);
    const outcome = await connectAgain(
      fetchJson,
      { id: item.connection.id, ...(item.project && { project: item.project.path }) },
      answers.current,
    );
    setConnecting(false);
    if (outcome.kind === 'asking') return setQuestions(outcome.questions);
    answers.current = {};
    if (outcome.kind === 'failed') return setError(outcome.error);
    done.current();
  };
  const giveUp = () => {
    answers.current = {};
    setQuestions(undefined);
  };

  const dialogs: ReactNode =
    shown && item && questions ? (
      <ConnectQuestionDialogs
        questions={questions}
        connection={item.connection}
        onAnswer={(more) => void connect(more)}
        onCancel={giveUp}
        onDismissHostKey={giveUp}
      />
    ) : null;
  return { reconnect: () => void connect(), connecting, error, dialogs };
}

/** "Not connected to <name>" and the button that connects again, in place of what could not be read. */
export function NotConnected({
  name,
  reconnect,
  connecting,
  error,
}: {
  name: string;
  reconnect: () => void;
  connecting: boolean;
  error?: string;
}) {
  return (
    <div role="group" aria-label="Not connected" className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
      <p className="m-0">Not connected to {name}</p>
      {error !== undefined && (
        <p role="alert" className="banner-danger m-0 whitespace-pre-wrap font-mono">
          {error}
        </p>
      )}
      <button type="button" className="btn btn-primary" onClick={reconnect} disabled={connecting}>
        Reconnect
      </button>
    </div>
  );
}
