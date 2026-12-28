// A stand-in for a host that lays out its own panels, for e2e/hostParts.spec.ts: the Explorer in one box, the
// Table tab or Console the host has on screen in another, one store between them. The host keeps its tab list
// (here in sessionStorage) and the Project; Agentable keeps what each tab holds, by session key and tab id.
import { createElement as h, Fragment, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Console,
  createAgentableStore,
  createFetchJson,
  Explorer,
  SshPrompt,
  TableTab,
} from '../../../dist/library/package/react.js';
import '../../../dist/library/package/style.css';

const params = new URLSearchParams(window.location.search);
const store = createAgentableStore(createFetchJson(params.get('token'), '/agentable'));
const PROJECTS = { a: params.get('a'), b: params.get('b'), none: undefined };
const SESSION = 'host-session';

const remembered = (key, fallback) => {
  const text = sessionStorage.getItem(key);
  return text === null ? fallback : JSON.parse(text);
};
const remember = (key, value) =>
  value === undefined ? sessionStorage.removeItem(key) : sessionStorage.setItem(key, JSON.stringify(value));

function Host() {
  const [project, setProject] = useState(() => remembered('project', 'a'));
  const [tabs, setTabs] = useState(() => remembered('tabs', []));
  const [active, setActive] = useState(() => remembered('active', undefined));
  const [heard, setHeard] = useState([]);
  const hear = (line) => setHeard((all) => [...all, line]);
  const changeTabs = (next, shown) => {
    setTabs(next);
    setActive(shown);
    remember('tabs', next);
    remember('active', shown);
  };
  const open = (tab) => changeTabs(tabs.some(({ id }) => id === tab.id) ? tabs : [...tabs, tab], tab.id);
  const close = async (tab) => {
    if (!(await store.confirmDiscard(SESSION, tab.id))) return hear(`kept ${tab.title}`);
    store.forget(SESSION, tab.id);
    const left = tabs.filter(({ id }) => id !== tab.id);
    changeTabs(left, left.at(-1)?.id);
    hear(`closed ${tab.title}`);
  };
  const choose = (next) => {
    setProject(next);
    remember('project', next);
  };
  const shown = tabs.find(({ id }) => id === active);
  const common = {
    store,
    project: PROJECTS[project],
    sessionKey: SESSION,
    theme: 'light',
    onAskAgent: (text) => hear(`ask ${text}`),
  };
  const openTable = (connectionId, schema, table, where) => {
    hear(`table ${schema}.${table}`);
    open({ id: `table:${connectionId}:${schema}.${table}`, kind: 'table', title: table, connectionId, schema, table, where });
  };
  return h(
    Fragment,
    null,
    h(
      'nav',
      null,
      [
        ['a', 'Project A'],
        ['b', 'Project B'],
        ['none', 'No project'],
      ].map(([id, label]) =>
        h('button', { key: id, type: 'button', 'aria-pressed': project === id, onClick: () => choose(id) }, label),
      ),
      // A host that follows a link into a table that is open gives its tab a new `where`.
      h(
        'button',
        { type: 'button', onClick: () => changeTabs(tabs.map((tab) => (tab.id === active ? { ...tab, where: "city = 'Zagreb'" } : tab)), active) },
        'Narrow to Zagreb',
      ),
    ),
    h(
      'div',
      { style: { display: 'flex', gap: 8 } },
      h(
        'div',
        { id: 'explorer', style: { width: 340, height: 560 } },
        h(Explorer, {
          ...common,
          // The host's switches: the `.env` to import from, and its own access section in the Connections dialog.
          envFile: params.get('env') ?? undefined,
          crossCheck: params.get('cross') === '1',
          // Its one setting is a draft of the dialog's, saved on Apply or OK and dropped on Cancel.
          accessSection: params.get('access')
            ? (connection) =>
                h(
                  Fragment,
                  null,
                  h('p', null, `Access of ${connection.name}`),
                  h(
                    'label',
                    null,
                    h('input', {
                      type: 'checkbox',
                      checked: connection.draft?.value === true,
                      onChange: (event) =>
                        connection.setDraft(
                          event.target.checked
                            ? { value: true, apply: async (saved) => hear(`access of ${saved.id} saved`) }
                            : undefined,
                        ),
                    }),
                    'Host access',
                  ),
                )
            : undefined,
          onOpenTable: openTable,
          onOpenConsole: (connectionId) => {
            hear(`console ${connectionId}`);
            const id = `console:${connectionId}:${tabs.length + 1}`;
            open({ id, kind: 'console', title: 'console', connectionId });
          },
        }),
      ),
      h(
        'div',
        { style: { display: 'flex', flexDirection: 'column' } },
        h(
          'div',
          { role: 'tablist', 'aria-label': 'Host tabs' },
          tabs.map((tab) =>
            h(
              'span',
              { key: tab.id },
              h('button', { type: 'button', role: 'tab', 'aria-selected': tab.id === active, onClick: () => changeTabs(tabs, tab.id) }, tab.title),
              h('button', { type: 'button', 'aria-label': `Close ${tab.title}`, onClick: () => void close(tab) }, 'x'),
            ),
          ),
        ),
        h(
          'div',
          { id: 'tab', style: { width: 760, height: 520 } },
          shown?.kind === 'table' &&
            h(TableTab, {
              ...common,
              key: shown.id,
              tabId: shown.id,
              connectionId: shown.connectionId,
              schema: shown.schema,
              table: shown.table,
              where: shown.where,
              onOpenTable: openTable,
              onShowInExplorer: (connectionId, schema, table) => hear(`explorer ${schema}.${table}`),
              onUnsavedChange: (unsaved) => hear(`${unsaved ? 'unsaved' : 'saved'} ${shown.title}`),
            }),
          shown?.kind === 'console' &&
            h(Console, {
              ...common,
              key: shown.id,
              tabId: shown.id,
              connectionId: shown.connectionId,
              onUnsavedChange: (unsaved) => hear(`${unsaved ? 'unsaved' : 'saved'} ${shown.title}`),
            }),
        ),
      ),
    ),
    // A host that draws what the system `ssh` asks itself, once, outside the parts.
    params.get('prompt') === 'host' && h('div', { id: 'prompt' }, h(SshPrompt, { store })),
    h('output', { style: { whiteSpace: 'pre' } }, heard.join('\n')),
  );
}

createRoot(document.getElementById('root')).render(h(Host));
