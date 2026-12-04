import { isDeepStrictEqual } from 'node:util';
import { mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AI_CLIENTS, type AiClient, type AiClientId, type AiClientList, type McpCommand } from '@agentable/shared';
import { httpError, readText } from '../jsonFile.ts';

/** How one AI client keeps its MCP servers: where, and how to read and change its file's text. */
interface ClientConfig {
  name: string;
  path: (homeDir: string) => string;
  /** Whether the text has the entry `name` with this command. */
  has: (text: string, path: string, name: string, command: McpCommand) => boolean;
  /** The text with the entry `name` set to this command, and nothing else changed. */
  set: (text: string, path: string, name: string, command: McpCommand) => string;
  /** The entry, to add by hand. */
  snippet: (name: string, command: McpCommand) => string;
}

type Entry = (command: McpCommand) => Record<string, unknown>;

/** A config with `{ "mcpServers": { <name>: <entry> } }` among whatever else is in it. */
function jsonConfig(name: string, path: ClientConfig['path'], entry: Entry): ClientConfig {
  const parse = (text: string, file: string): Record<string, unknown> => {
    if (!text.trim()) return {};
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw httpError(409, `${file} is not valid JSON; it was left as it is`);
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw httpError(409, `${file} is not a JSON object; it was left as it is`);
    }
    return data as Record<string, unknown>;
  };
  const serversOf = (data: Record<string, unknown>, file: string) => {
    const servers = data.mcpServers ?? {};
    if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) {
      throw httpError(409, `mcpServers in ${file} is not a JSON object; it was left as it is`);
    }
    return servers as Record<string, unknown>;
  };
  return {
    name,
    path,
    has: (text, file, server, command) =>
      isDeepStrictEqual(serversOf(parse(text, file), file)[server], entry(command)),
    set: (text, file, server, command) => {
      const data = parse(text, file);
      data.mcpServers = { ...serversOf(data, file), [server]: entry(command) };
      return `${JSON.stringify(data, null, 2)}\n`;
    },
    snippet: (server, command) => JSON.stringify({ mcpServers: { [server]: entry(command) } }, null, 2),
  };
}

/** TOML basic strings take JSON's escapes. */
const tomlString = (value: string) => JSON.stringify(value);

/** Codex's `config.toml`: a `[mcp_servers.<name>]` table, written as text so that comments and order stay. */
const codexConfig: ClientConfig = {
  name: 'Codex',
  path: (homeDir) => join(homeDir, '.codex', 'config.toml'),
  has: (text, _file, server, command) =>
    `${text.replaceAll('\r\n', '\n')}\n`.includes(`${codexTable(server, command)}\n`),
  set: (text, _file, server, command) => {
    // Our table and its subtables (`[mcp_servers.<name>.env]`) go, up to the next other table.
    const key = server.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const ours = new RegExp(`^\\s*\\[\\s*mcp_servers\\.(?:${key}|"${key}")\\s*(?:\\]|\\.)`);
    const kept: string[] = [];
    let skipping = false;
    for (const line of text.split('\n')) {
      if (/^\s*\[/.test(line)) skipping = ours.test(line);
      if (!skipping) kept.push(line);
    }
    const rest = kept.join('\n').replace(/\n*$/, '');
    return `${rest ? `${rest}\n\n` : ''}${codexTable(server, command)}\n`;
  },
  snippet: (server, command) => codexTable(server, command),
};

const codexTable = (server: string, { command, args }: McpCommand) =>
  [
    `[mcp_servers.${/^[\w-]+$/.test(server) ? server : tomlString(server)}]`,
    `command = ${tomlString(command)}`,
    `args = [${args.map(tomlString).join(',')}]`,
  ].join('\n');

/** Claude Desktop's folder, as its documentation gives it for each system. */
const claudeDesktopFolder = (homeDir: string) => {
  if (process.platform === 'darwin') return join(homeDir, 'Library', 'Application Support', 'Claude');
  if (process.platform === 'win32') return join(homeDir, 'AppData', 'Roaming', 'Claude');
  return join(homeDir, '.config', 'Claude');
};

/**
 * Every path is in the home folder given to the handler, never one an environment variable names
 * (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`): what is installed is what Settings show.
 */
const CLIENTS: Record<AiClientId, ClientConfig> = {
  // User scope: what `claude mcp add --scope user` writes.
  'claude-code': jsonConfig(
    'Claude Code',
    (homeDir) => join(homeDir, '.claude.json'),
    ({ command, args }) => ({ type: 'stdio', command, args, env: {} }),
  ),
  'claude-desktop': jsonConfig(
    'Claude Desktop',
    (homeDir) => join(claudeDesktopFolder(homeDir), 'claude_desktop_config.json'),
    ({ command, args }) => ({ command, args }),
  ),
  codex: codexConfig,
  cursor: jsonConfig(
    'Cursor',
    (homeDir) => join(homeDir, '.cursor', 'mcp.json'),
    ({ command, args }) => ({ type: 'stdio', command, args }),
  ),
};

/**
 * Written aside and moved into place, so that an interrupted write cannot leave half a config. A link, as
 * dotfile managers make, is written through, and the file keeps its mode.
 */
function writeConfig(path: string, text: string) {
  let target = path;
  let mode = 0o600;
  try {
    target = realpathSync(path);
    mode = statSync(target).mode & 0o777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }
  const aside = `${target}.agentable.tmp`;
  rmSync(aside, { force: true });
  writeFileSync(aside, text, { flag: 'wx', mode });
  renameSync(aside, target);
}

/** The AI clients `name` (this install's server) can be added to, by `command`. */
export function aiClients(homeDir: string, name: string, command: McpCommand | undefined) {
  const describe = (id: AiClientId): AiClient => {
    const config = CLIENTS[id];
    const configPath = config.path(homeDir);
    let installed = false;
    try {
      const text = readText(configPath);
      installed = !!command && text !== undefined && config.has(text, configPath, name, command);
    } catch {
      // A config that cannot be read has nothing of ours; installing says why.
    }
    return { id, name: config.name, configPath, installed, snippet: command ? config.snippet(name, command) : '' };
  };

  return {
    list: (): AiClientList => ({
      name,
      ...(command && { command, snippet: CLIENTS['claude-desktop'].snippet(name, command) }),
      clients: AI_CLIENTS.map(describe),
    }),
    install(id: string): AiClient {
      if (!(AI_CLIENTS as readonly string[]).includes(id)) throw httpError(400, `There is no AI client ${id}`);
      if (!command) throw httpError(409, 'This install cannot be started by an AI client');
      const config = CLIENTS[id as AiClientId];
      const path = config.path(homeDir);
      writeConfig(path, config.set(readText(path) ?? '', path, name, command));
      return describe(id as AiClientId);
    },
  };
}
