/** Connecting a Connection again, from a Table tab or a Console that found its session gone. */
import { API_PATHS, type ConnectAnswers, type ConnectionRef, type ConnectQuestions, type ConnectResult } from '@agentable/shared';
import { errorText, type FetchJson } from './api.ts';

/** What the server answers a read through a Connection that is not connected. */
export const NOT_CONNECTED = 'Not connected';

/** Said once, after Reconnect, by a Console that had a transaction open. */
export const LOST_TRANSACTION = 'Connection was lost; its open transaction was rolled back.';

/** The request failed because the Connection has no session (it was lost, or never connected since a reload). */
export const isNotConnected = (reason: unknown) => reason instanceof Error && reason.message === NOT_CONNECTED;

/** How an attempt to connect ended. */
export type ConnectOutcome =
  | { kind: 'connected'; warning?: string }
  | { kind: 'asking'; questions: ConnectQuestions }
  | { kind: 'failed'; error: string };

/** Asks the explorer's connect route, as the explorer does. */
export async function connectAgain(
  fetchJson: FetchJson,
  ref: ConnectionRef,
  answers: ConnectAnswers,
): Promise<ConnectOutcome> {
  const body = { id: ref.id, project: ref.project, ...answers };
  let result: ConnectResult;
  try {
    result = (await fetchJson(API_PATHS.explorer, { method: 'POST', body })) as ConnectResult;
  } catch (reason) {
    return { kind: 'failed', error: errorText(reason) };
  }
  const { connected, passwordProblem, ...questions } = result;
  if (connected) return { kind: 'connected', ...(passwordProblem && { warning: passwordProblem }) };
  if (Object.keys(questions).length) return { kind: 'asking', questions };
  return { kind: 'failed', error: `Could not connect.` };
}
