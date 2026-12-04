import { useEffect, useState } from 'react';
import {
  AI_ACCESS,
  API_PATHS,
  type AiAccess,
  type AiAccessChange,
  type AiConnection,
  type AiConnectionList,
} from '@agentable/shared';
import { errorText, type FetchJson } from '../api.ts';
import { TierTag } from './Safety.tsx';

const ACCESS_NAMES: Record<AiAccess, string> = {
  none: 'None',
  'schema-only': 'Schema only',
  'read-only': 'Read-only',
  'read-write': 'Read-write',
};

const keyOf = ({ id, project }: AiConnection) => JSON.stringify([id, project]);

/** The design's "MCP server" settings: for now, the AI access of each Connection. */
export function McpSettings({ fetchJson }: { fetchJson: FetchJson }) {
  const [list, setList] = useState<AiConnectionList>();
  const [error, setError] = useState('');

  useEffect(() => {
    fetchJson(API_PATHS.aiAccess).then(
      (answer) => setList(answer as AiConnectionList),
      (reason) => setError(errorText(reason)),
    );
  }, [fetchJson]);

  const change = async (connection: AiConnection, access: AiAccess) => {
    const body: AiAccessChange = {
      id: connection.id,
      project: connection.project,
      access,
    };
    setError('');
    try {
      const changed = (await fetchJson(API_PATHS.aiAccess, {
        method: 'PUT',
        body,
      })) as AiConnection;
      setList(
        (current) =>
          current && {
            ...current,
            connections: current.connections.map((each) => (keyOf(each) === keyOf(changed) ? changed : each)),
          },
      );
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="h m-0 text-[30px]">MCP server</h1>
        <p className="muted m-0 max-w-[640px]">
          AI clients (Claude Code, Claude Desktop, Codex, Cursor) start <code className="mono">agentable --mcp</code>{' '}
          and use your connections through it, as each connection's AI access allows. It works with this window closed.
        </p>
      </div>
      <section className="flex flex-col gap-3" aria-labelledby="mcp-access">
        <div className="flex items-baseline gap-2.5">
          <h2 id="mcp-access" className="h m-0 text-[21px]">
            Access per connection
          </h2>
          <span className="help">Kept on this machine only. New connections start from their Tier.</span>
        </div>
        <div className="card overflow-auto">
          <table className="tbl" aria-labelledby="mcp-access">
            <thead>
              <tr>
                <th>Connection</th>
                <th>Tier</th>
                <th>AI access</th>
              </tr>
            </thead>
            <tbody>
              {list?.connections.map((connection) => (
                <tr key={keyOf(connection)} className="cursor-default">
                  <td className="font-semibold">{connection.name}</td>
                  <td>
                    <TierTag tier={connection.tier} />
                  </td>
                  <td>
                    <select
                      className="input w-auto"
                      aria-label={`AI access for ${connection.name}`}
                      value={connection.access}
                      onChange={(event) => void change(connection, event.target.value as AiAccess)}
                    >
                      {AI_ACCESS.map((access) => (
                        <option key={access} value={access}>
                          {ACCESS_NAMES[access]}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {list?.connections.length === 0 && <p className="help m-0 p-3.5">No connections yet.</p>}
        </div>
        <p role="note" aria-label="Read-only grants" className="help m-0 max-w-[640px]">
          Use a database user with read-only grants for connections AI clients may read but not change. Read-only
          and Schema only are enforced twice, by allowing single statements that read and by running them in a
          read-only session, but a database user that cannot write is the surest guard.
        </p>
        {[...(list?.problems ?? []), ...(error ? [error] : [])].map((problem) => (
          <p key={problem} role="status" className="help m-0">
            {problem}
          </p>
        ))}
      </section>
    </>
  );
}
