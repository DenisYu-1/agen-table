// A stand-in for a host program, for e2e/host.spec.ts. It uses the built library (`pnpm build:library`),
// shows it in a panel of its own size, and reaches a handler it mounted under `/agentable`.
import { createElement as h, Fragment, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Agentable, createFetchJson } from '../../../dist/library/package/react.js';
import '../../../dist/library/package/style.css';

const params = new URLSearchParams(window.location.search);
const fetchJson = createFetchJson(params.get('token'), '/agentable');

function Host() {
  const [theme, setTheme] = useState('dark');
  const [heard, setHeard] = useState([]);
  const onThemeChange = (next) => {
    setHeard((all) => [...all, next]);
    setTheme(next);
  };
  // `?ownTheme`: the host leaves the theme to Agentable.
  const props = params.has('ownTheme') ? { fetchJson } : { fetchJson, theme, onThemeChange };
  return h(
    Fragment,
    null,
    h('div', { id: 'panel', style: { width: 600, height: 400 } }, h(Agentable, props)),
    h('output', null, heard.join(' ')),
  );
}

createRoot(document.getElementById('root')).render(h(Host));
