import { createRoot } from 'react-dom/client';
import { Agentable, createFetchJson, type AgentableProps } from './index.ts';
import './page.css';
import { takeToken } from './token.ts';

declare global {
  interface Window {
    /** The native pickers the Desktop app's preload offers; a browser has none. */
    agentableDesktop?: Pick<AgentableProps, 'pickFile' | 'pickFolder'>;
  }
}

const fetchJson = createFetchJson(takeToken());

createRoot(document.getElementById('root')!).render(<Agentable fetchJson={fetchJson} {...window.agentableDesktop} />);
