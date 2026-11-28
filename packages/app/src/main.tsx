import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { takeToken } from './token.ts';

createRoot(document.getElementById('root')!).render(<App token={takeToken()} />);
