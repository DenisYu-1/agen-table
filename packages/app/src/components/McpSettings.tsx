import { useEffect, useState } from 'react';
import {
  AI_ACCESS,
  API_PATHS,
  MASK_PATTERNS,
  type AiAccess,
  type AiAccessChange,
  type AiActivityList,
  type AiCallStatus,
  type AiConnection,
  type AiConnectionList,
  type AiMasking,
  type AiMaskingChange,
  type AiTool,
  type AiToolChange,
  type AiToolList,
} from '@agentable/shared';
import { errorText, type FetchJson } from '../api.ts';
import { McpInstall } from './McpInstall.tsx';
import { TierTag } from './Safety.tsx';

const ACCESS_NAMES: Record<AiAccess, string> = {
  none: 'None',
  'schema-only': 'Schema only',
  'read-only': 'Read-only',
  'read-write': 'Read-write',
};

const keyOf = ({ id, project }: AiConnection) => JSON.stringify([id, project]);

/** The `tag` look of each status. */
const STATUS_TAGS: Record<AiCallStatus, string> = {
  ok: '',
  failed: 'danger',
  blocked: 'danger',
  denied: 'danger',
};

const timeOf = (at: string) => new Date(at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' });

/** The design's "MCP server" settings: the AI access of each Connection, the tool switches and AI activity. */
export function McpSettings({ fetchJson }: { fetchJson: FetchJson }) {
  const [list, setList] = useState<AiConnectionList>();
  const [activity, setActivity] = useState<AiActivityList>();
  const [error, setError] = useState('');

  useEffect(() => {
    fetchJson(API_PATHS.aiAccess).then(
      (answer) => setList(answer as AiConnectionList),
      (reason) => setError(errorText(reason)),
    );
    fetchJson(API_PATHS.aiActivity).then(
      (answer) => setActivity(answer as AiActivityList),
      (reason) => setError(errorText(reason)),
    );
  }, [fetchJson]);

  const put = async (path: string, body: AiAccessChange | AiMaskingChange) => {
    setError('');
    try {
      const changed = (await fetchJson(path, { method: 'PUT', body })) as AiConnection;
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
  const change = (connection: AiConnection, settings: Pick<AiAccessChange, 'access' | 'askBeforeWrites'>) =>
    put(API_PATHS.aiAccess, { id: connection.id, project: connection.project, ...settings });
  const mask = (connection: AiConnection, masking: AiMasking) =>
    put(API_PATHS.aiMasking, { id: connection.id, project: connection.project, ...masking });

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
                <th>Ask before writes</th>
                <th>Mask columns</th>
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
                      onChange={(event) => void change(connection, { access: event.target.value as AiAccess })}
                    >
                      {AI_ACCESS.map((access) => (
                        <option key={access} value={access}>
                          {ACCESS_NAMES[access]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      role="switch"
                      className="toggle"
                      aria-label={`Ask before writes on ${connection.name}`}
                      title={
                        connection.tier === 'production'
                          ? 'A production connection always asks before writes'
                          : "An AI client's write waits for your yes in a dialog"
                      }
                      checked={connection.askBeforeWrites}
                      disabled={connection.tier === 'production'}
                      onChange={(event) => void change(connection, { askBeforeWrites: event.target.checked })}
                    />
                  </td>
                  <td>
                    <MaskCell connection={connection} onChange={(masking) => void mask(connection, masking)} />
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
        <p role="note" aria-label="Writes" className="help m-0 max-w-[640px]">
          AI clients write on Read-write only, never on a Read-only connection. Asking before writes shows each write
          in a dialog, with this window closed too: Deny is the default, and the answer when there is none within a
          minute. Allow for this session lasts until the AI client stops Agentable's MCP server.
        </p>
        <p role="note" aria-label="Masking limit" className="help m-0 max-w-[640px]">
          Masked columns: AI clients get ••• in place of the values of columns whose names match a pattern (
          <code className="mono">*</code> any text, <code className="mono">?</code> one character). A query that uses
          one other than as a column of its own, in an expression, a function, WHERE, JOIN or ORDER BY, is refused.
          Masking goes by column names, so it protects against accidents, not against an AI client set on getting
          round it: give such a client no access, or a database user without the columns.
        </p>
        {[...(list?.problems ?? []), ...(error ? [error] : [])].map((problem) => (
          <p key={problem} role="status" className="help m-0">
            {problem}
          </p>
        ))}
      </section>
      <McpTools fetchJson={fetchJson} />
      <section className="flex flex-col gap-3" aria-labelledby="mcp-activity">
        <h2 id="mcp-activity" className="h m-0 text-[21px]">
          Activity log
        </h2>
        <div className="card overflow-auto">
          <table className="tbl" aria-labelledby="mcp-activity">
            <thead>
              <tr>
                <th>Time</th>
                <th>Client</th>
                <th>Tool</th>
                <th>Connection</th>
                <th>Arguments</th>
                <th className="text-right">Result</th>
              </tr>
            </thead>
            <tbody>
              {activity?.entries.map((entry) => (
                <tr key={entry.id} className="cursor-default">
                  <td className="mono muted text-[11.5px] whitespace-nowrap">{timeOf(entry.at)}</td>
                  <td className="whitespace-nowrap">{entry.client}</td>
                  <td className="mono text-[11.5px] text-accent-800">{entry.tool}</td>
                  <td className="whitespace-nowrap">{entry.connectionName ?? entry.connection?.id ?? '—'}</td>
                  <td
                    className="mono max-w-[300px] overflow-hidden text-[11.5px] text-ellipsis whitespace-nowrap"
                    title={entry.arguments}
                  >
                    {entry.arguments === '{}' ? '' : entry.arguments}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    <span className={`tag ${STATUS_TAGS[entry.status]}`} title={entry.result}>
                      {entry.status === 'ok' ? entry.result : entry.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {activity?.entries.length === 0 && <p className="help m-0 p-3.5">No AI client has made a call yet.</p>}
        </div>
        <span className="help">
          Every call AI clients made or attempted, the newest first. Passwords are left out, as in the history.
        </span>
        {activity?.problem && (
          <p role="status" className="help m-0">
            {activity.problem}
          </p>
        )}
      </section>
      <McpInstall fetchJson={fetchJson} />
    </>
  );
}

/** The masking switch of a Connection and its patterns, written comma-separated and saved on Enter or leaving. */
function MaskCell({ connection, onChange }: { connection: AiConnection; onChange: (masking: AiMasking) => void }) {
  const masking = connection.masking ?? { on: false, patterns: MASK_PATTERNS };
  const written = masking.patterns.join(', ');
  const [draft, setDraft] = useState(written);
  useEffect(() => setDraft(written), [written]);
  const save = () => {
    const patterns = draft
      .split(',')
      .map((each) => each.trim())
      .filter(Boolean);
    if (patterns.join(', ') !== written) onChange({ ...masking, patterns });
  };
  return (
    <div className="flex items-center gap-2">
      <input
        type="checkbox"
        role="switch"
        className="toggle"
        aria-label={`Mask columns on ${connection.name}`}
        checked={masking.on}
        onChange={(event) => onChange({ ...masking, on: event.target.checked })}
      />
      <input
        className="input mono w-[220px] text-[11.5px]"
        aria-label={`Masked column patterns for ${connection.name}`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') save();
        }}
      />
    </div>
  );
}

/** One switch per MCP tool, for every Connection: a tool that is off is not offered to AI clients. */
function McpTools({ fetchJson }: { fetchJson: FetchJson }) {
  const [tools, setTools] = useState<AiTool[]>();
  const [error, setError] = useState('');

  useEffect(() => {
    fetchJson(API_PATHS.aiTools).then(
      (answer) => setTools((answer as AiToolList).tools),
      (reason) => setError(errorText(reason)),
    );
  }, [fetchJson]);

  const turn = async (tool: AiTool, on: boolean) => {
    const body: AiToolChange = { name: tool.name, on };
    setError('');
    try {
      const changed = (await fetchJson(API_PATHS.aiTools, { method: 'PUT', body })) as AiTool;
      setTools((current) => current?.map((each) => (each.name === changed.name ? changed : each)));
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="mcp-tools">
      <div className="flex items-baseline gap-2.5">
        <h2 id="mcp-tools" className="h m-0 text-[21px]">
          Tools
        </h2>
        <span className="help">For every connection. A tool that is off is not offered to AI clients.</span>
      </div>
      <div className="card overflow-auto">
        <table className="tbl" aria-labelledby="mcp-tools">
          <thead>
            <tr>
              <th>Tool</th>
              <th>What it does</th>
              <th>Kind</th>
              <th className="text-right">On</th>
            </tr>
          </thead>
          <tbody>
            {tools?.map((tool) => (
              <tr key={tool.name} className="cursor-default">
                <td className="mono whitespace-nowrap text-xs" title={tool.title}>
                  {tool.name}
                </td>
                <td>{tool.description}</td>
                <td>
                  <span className={`tag${tool.kind === 'write' ? ' warn' : ''}`}>{tool.kind}</span>
                </td>
                <td className="text-right">
                  <input
                    type="checkbox"
                    role="switch"
                    className="toggle"
                    aria-label={tool.name}
                    checked={tool.on}
                    onChange={(event) => void turn(tool, event.target.checked)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && (
        <p role="status" className="help m-0">
          {error}
        </p>
      )}
    </section>
  );
}
