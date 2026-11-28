import { homedir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from './devServer.ts';

const homeDir = homedir();
const dev = await startDevServer({ dataDir: join(homeDir, '.agentable'), homeDir });
console.log(`Agentable: ${dev.url}`);
dev.openBrowser();
