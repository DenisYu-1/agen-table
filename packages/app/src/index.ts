/** The components half of the Embedding API. The Desktop app's page (main.tsx) uses nothing else. */
import './styles.css';

export type { Theme } from '@agentable/shared';
export { Agentable, type AgentableProps } from './Agentable.tsx';
export { createFetchJson, type FetchJson } from './api.ts';
export { AgentableStore, createAgentableStore } from './store.ts';
export {
  Console,
  Explorer,
  TableTab,
  type ConsoleProps,
  type ExplorerProps,
  type OpenTableCallback,
  type PartProps,
  type TableTabProps,
} from './parts.tsx';
