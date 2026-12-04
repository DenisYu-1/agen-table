/**
 * A call that was not let through: `blocked` by AI access or a switch in Settings, `denied` by the user. Thrown
 * by a tool, the AI client is shown the message and AI activity says which it was.
 */
export class RefusedCall extends Error {
  readonly status: 'blocked' | 'denied';
  constructor(status: 'blocked' | 'denied', message: string) {
    super(message);
    this.status = status;
  }
}

export const blocked = (message: string) => new RefusedCall('blocked', message);
export const denied = (message: string) => new RefusedCall('denied', message);
