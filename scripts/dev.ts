import { startDevServer } from './devServer.ts';

const dev = await startDevServer();
console.log(`Agentable: ${dev.url}`);
dev.openBrowser();
