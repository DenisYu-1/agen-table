/** `agentable --mcp` without Electron: the MCP server on this process's stdio, for `<dataDir> <homeDir>`. */
import { serveMcp } from '../../src/index.ts';

const [dataDir, homeDir] = process.argv.slice(2) as [string, string];
await serveMcp({ dataDir, homeDir, store: { id: 'test', label: 'Test', projectFolder: '.test' } });
