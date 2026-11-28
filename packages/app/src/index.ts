/** The components half of the Embedding API. The Desktop app's page (main.tsx) uses nothing else. */
import './styles.css';

export type { Theme } from '@agentable/shared';
export { Agentable, type AgentableProps } from './Agentable.tsx';
export { createFetchJson, type FetchJson } from './api.ts';
