import { homedir, userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';

describe('test isolation', () => {
  // userInfo() reads the account database, homedir() reads HOME.
  it('runs with a throwaway home folder, so ~/.agentable/ is out of reach', () => {
    expect(homedir()).not.toBe(userInfo().homedir);
  });
});
