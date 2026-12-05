import { API_PATHS } from '@agentable/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentableStore } from '../src/store.ts';

/** A store whose server kept these tab states for session `s`, as after a reload. */
function storeWith(tabs: Record<string, Record<string, unknown>>) {
  const fetchJson = vi.fn(async (path: string) => {
    if (path === `${API_PATHS.tabStates}?session=s`) return { tabs };
    return {};
  });
  return createAgentableStore(fetchJson);
}

const pendingUpdate = { updates: [[0, { original: [1, 'a'], set: [[1, 'b']] }]], deletes: [], inserts: [] };

describe('unsaved work of a tab not shown since the page loaded', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('counts the Pending changes kept on the server, and asks before they go', async () => {
    const store = storeWith({ users: { where: '', orderBy: '', pending: pendingUpdate } });
    const confirm = vi.fn(() => false);
    vi.stubGlobal('window', { confirm });

    expect(await store.hasUnsavedWork('s', 'users')).toBe(true);
    expect(await store.confirmDiscard('s', 'users')).toBe(false);
    expect(confirm).toHaveBeenCalledWith('Discard 1 pending change?');
  });

  it('lets a tab with nothing pending go without asking', async () => {
    const store = storeWith({ users: { where: 'id > 1', orderBy: '' } });
    const confirm = vi.fn(() => false);
    vi.stubGlobal('window', { confirm });

    expect(await store.hasUnsavedWork('s', 'users')).toBe(false);
    expect(await store.confirmDiscard('s', 'users')).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('counts a Console\'s typed SQL that is not saved as a query, not empty or saved SQL', async () => {
    const store = storeWith({
      typed: { text: 'SELECT 1;' },
      empty: { text: '  ' },
      saved: { text: 'SELECT 2;', saved: 'SELECT 2;' },
      changed: { text: 'SELECT 3;', saved: 'SELECT 2;' },
    });
    vi.stubGlobal('window', { confirm: vi.fn(() => true) });

    expect(await store.hasUnsavedWork('s', 'typed')).toBe(true);
    expect(await store.hasUnsavedWork('s', 'empty')).toBe(false);
    expect(await store.hasUnsavedWork('s', 'saved')).toBe(false);
    expect(await store.hasUnsavedWork('s', 'changed')).toBe(true);
  });
});
