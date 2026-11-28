import { homedir } from 'node:os';
import { join } from 'node:path';
import { AGENTABLE_STORE } from '@agentable/shared';
import { startDevServer } from './devServer.ts';

const homeDir = homedir();
const dev = await startDevServer({ dataDir: join(homeDir, '.agentable'), homeDir, store: AGENTABLE_STORE });
console.log(`Agentable: ${dev.url}`);
dev.openBrowser();
