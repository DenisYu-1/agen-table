import { describe, expect, it } from 'vitest';
import { memorySecrets } from '../src/index.ts';

describe('memorySecrets', () => {
  it('keeps the last value of a secret until it is deleted', async () => {
    const secrets = memorySecrets();
    expect(await secrets.get('a')).toBeUndefined();
    await secrets.set('a', 'one');
    await secrets.set('a', 'two');
    expect(await secrets.get('a')).toBe('two');
    await secrets.delete('a');
    expect(await secrets.get('a')).toBeUndefined();
  });

  it('shares nothing between two stores', async () => {
    const first = memorySecrets();
    await first.set('a', 'one');
    expect(await memorySecrets().get('a')).toBeUndefined();
  });
});
