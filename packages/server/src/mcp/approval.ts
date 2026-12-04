import type { AiConnection } from '@agentable/shared';
import { denied } from './refused.ts';

/** What the user is asked to allow: which AI client wants to do what, on which Connection. */
export interface ApprovalRequest {
  /** The AI client, as it named itself. */
  client: string;
  connection: AiConnection;
  /** What would be done, such as "Run this SQL". */
  action: string;
  /** The SQL, or whatever else the user must see to decide. */
  details: string;
  /**
   * Each one must be seen: it is asked every time, the user may allow it once only (no "Allow for this session"),
   * and what they allowed for the session does not count for it. A Migration file is.
   */
  onlyOnce?: true;
}

/** The user's answer. `session`: the same again on this Connection, until the MCP process ends. */
export type Approval = 'deny' | 'once' | 'session';

/**
 * Asks the user, as the Desktop app's native dialog does. Deny must be its default. `signal` aborts when the
 * answer is not wanted anymore (no answer in time): the dialog is to close then.
 */
export type Approver = (request: ApprovalRequest, signal: AbortSignal) => Promise<Approval>;

/** No one is there to ask: every request is denied. */
export const nobodyToAsk: Approver = async () => 'deny';

/** How long the user has to answer before the request is denied. */
export const APPROVAL_MS = 60_000;

/**
 * Asks the user through `approve`, and throws `denied(...)` unless they allow it in `ms`. What they allow for the
 * session is not asked again by this one (one per MCP process), unless it is to be allowed `onlyOnce`.
 */
export function approvals(approve: Approver, ms = APPROVAL_MS) {
  const allowed = new Set<string>();
  return async (request: ApprovalRequest): Promise<void> => {
    const { id, project } = request.connection;
    const key = JSON.stringify([request.action, id, project]);
    if (!request.onlyOnce && allowed.has(key)) return;
    const timeout = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => {
        timeout.abort();
        resolve('late');
      }, ms);
    });
    let answer: Approval | 'late';
    try {
      answer = await Promise.race([approve(request, timeout.signal), late]);
    } catch {
      answer = 'deny';
    } finally {
      clearTimeout(timer);
    }
    if (answer === 'late') {
      throw denied(`The user was asked and did not answer within ${ms / 1000} seconds, so it was not done.`);
    }
    if (answer === 'deny') throw denied('The user denied it in Agentable.');
    if (answer === 'session' && !request.onlyOnce) allowed.add(key);
  };
}
