import { useEffect, useState } from 'react';
import {
  API_PATHS,
  type AiClient,
  type AiClientId,
  type AiClientInstall,
  type AiClientList,
} from '@agentable/shared';
import { errorText, type FetchJson } from '../api.ts';

type Choice = AiClientId | 'other';

/** The design's "Connect a client": one click adds the MCP server to an AI client, or a snippet to copy. */
export function McpInstall({ fetchJson }: { fetchJson: FetchJson }) {
  const [list, setList] = useState<AiClientList>();
  const [choice, setChoice] = useState<Choice>('claude-code');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchJson(API_PATHS.aiClients).then(
      (answer) => setList(answer as AiClientList),
      (reason) => setResult(errorText(reason)),
    );
  }, [fetchJson]);

  const client = list?.clients.find((each) => each.id === choice);
  const snippet = client ? client.snippet : list?.snippet;

  const install = async (target: AiClient) => {
    const body: AiClientInstall = { client: target.id };
    setBusy(true);
    setResult('');
    try {
      const changed = (await fetchJson(API_PATHS.aiClients, { method: 'POST', body })) as AiClient;
      const clients = (current: AiClient[]) => current.map((each) => (each.id === changed.id ? changed : each));
      setList((current) => current && { ...current, clients: clients(current.clients) });
      setResult(`Added to ${changed.name}. Restart ${changed.name} to use it.`);
    } catch (reason) {
      setResult(`Not added: ${errorText(reason)}`);
    } finally {
      setBusy(false);
    }
  };

  const copy = () => {
    if (snippet) void navigator.clipboard.writeText(snippet).then(() => setResult('Copied'));
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="mcp-clients">
      <div className="flex items-baseline gap-2.5">
        <h2 id="mcp-clients" className="h m-0 text-[21px]">
          Connect a client
        </h2>
        <span className="help">The client starts this app's MCP server itself.</span>
      </div>
      <div className="seg flex-wrap self-start" role="group" aria-label="AI client">
        {[...(list?.clients ?? []), { id: 'other' as const, name: 'Other' }].map((each) => (
          <button
            type="button"
            key={each.id}
            aria-pressed={each.id === choice}
            onClick={() => {
              setChoice(each.id);
              setResult('');
            }}
          >
            {each.name}
          </button>
        ))}
      </div>
      {list && !list.command && (
        <p className="help m-0">This install cannot be started by an AI client: use the Desktop app.</p>
      )}
      {client && list?.command && (
        <div className="flex flex-wrap items-center gap-2.5">
          <button type="button" className="btn" disabled={busy} onClick={() => void install(client)}>
            Add to {client.name}
          </button>
          {client.installed && <span className="tag test">Added</span>}
          <span className="mono muted text-[12px]">{client.configPath}</span>
        </div>
      )}
      {snippet && (
        <>
          <div className="relative">
            <pre className="code" aria-label="Setup">
              {snippet}
            </pre>
            <button type="button" className="btn btn-sm absolute top-1.5 right-1.5 bg-bg" onClick={copy}>
              Copy setup
            </button>
          </div>
          <span className="help">
            {client
              ? "Or add this to the file above yourself."
              : "Most AI clients read this from their MCP config file; see the client's documentation for where."}
          </span>
        </>
      )}
      {result && (
        <p role="status" aria-label="Install result" className="help m-0">
          {result}
        </p>
      )}
    </section>
  );
}
