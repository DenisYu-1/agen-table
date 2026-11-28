import { createRoot } from 'react-dom/client';
import { createFetchJson } from './api.ts';
import { App } from './App.tsx';
import './page.css';
import { takeToken } from './token.ts';

const fetchJson = createFetchJson(takeToken());

createRoot(document.getElementById('root')!).render(<App fetchJson={fetchJson} />);
