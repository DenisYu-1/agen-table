import { createRoot } from 'react-dom/client';
import { Agentable, createFetchJson } from './index.ts';
import './page.css';
import { takeToken } from './token.ts';

const fetchJson = createFetchJson(takeToken());

createRoot(document.getElementById('root')!).render(<Agentable fetchJson={fetchJson} />);
