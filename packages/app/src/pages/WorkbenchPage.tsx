import type { ConnectionRef, ProjectConnections } from '@agentable/shared';
import { ChevronsDownUp, Database, RefreshCw, Settings } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FetchJson } from '../api.ts';
import { ConnectionSwitcher } from '../components/ConnectionSwitcher.tsx';
import { ConnectQuestionDialogs } from '../components/ConnectQuestionDialogs.tsx';
import { ExplorerTree } from '../components/ExplorerTree.tsx';
import { Brand, ThemeButton } from '../components/TopBar.tsx';
import { versionLabel } from '../engines.ts';
import { nodeId, useExplorer } from '../explorer.ts';
import { keyOf, type Item } from '../home.ts';

/** A call to show the workbench, on one Connection or as it was left. A new object each time. */
export interface WorkbenchRequest {
  on?: ConnectionRef;
}

interface Props {
  fetchJson: FetchJson;
  /** The server's name and version. */
  status: string;
  /** It stays mounted while other pages show, so that nothing in it is lost. */
  shown: boolean;
  request: WorkbenchRequest;
  onHome: () => void;
  onSettings: () => void;
  onToggleTheme: () => void;
  onNew: (projects: ProjectConnections[]) => void;
}

/** The design's workbench: the explorer beside what is being worked on. */
export function WorkbenchPage(props: Props) {
  const { fetchJson, status, shown, request, onHome, onSettings, onToggleTheme, onNew } = props;
  const explorer = useExplorer(fetchJson, shown);
  const { list, items, connected, attempts, select, problem } = explorer;
  const [chosen, setChosen] = useState<string>();
  const [panel, setPanel] = useState(true);

  useEffect(() => {
    if (!request.on) return;
    const key = keyOf(request.on.id, request.on.project);
    setChosen(key);
    select(nodeId(key));
  }, [request, select]);

  // Without a choice, or with one that is gone: one that is connected, or the first.
  const current = items.find(({ key }) => key === chosen) ?? items.find(({ key }) => connected[key]) ?? items[0];
  const live = current && connected[current.key];
  const asking = items.find(({ key }) => attempts[key]?.questions);
  const switchTo = (item: Item) => {
    setChosen(item.key);
    select(nodeId(item.key));
  };

  return (
    <div className={shown ? 'flex min-h-0 flex-1 flex-col' : undefined} hidden={!shown}>
      <div className="envbar" data-color={current?.connection.color} />
      <header className="topbar">
        <Brand onClick={onHome} />
        <span className="vr" />
        <ConnectionSwitcher
          items={items}
          current={current}
          live={live}
          onSwitch={switchTo}
          onAll={onHome}
          onNew={() => onNew(list?.projects ?? [])}
        />
        <span className="flex-1" />
        <ThemeButton onClick={onToggleTheme} />
        <button type="button" className="ib" onClick={onSettings} aria-label="Settings" title="Settings">
          <Settings size={15} strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="rail" aria-label="Tool windows">
          <button
            type="button"
            className="ib"
            aria-pressed={panel}
            aria-label="Explorer"
            title="Explorer"
            onClick={() => setPanel(!panel)}
          >
            <Database size={17} strokeWidth={1.5} aria-hidden />
          </button>
        </nav>
        {panel && (
          <aside aria-label="Explorer" className="flex min-h-0 w-[276px] flex-none flex-col border-r border-divider">
            <div className="panelhead">
              <span className="cap flex-1 pl-1">Explorer</span>
              <button type="button" className="ib" onClick={explorer.refresh} aria-label="Refresh" title="Refresh">
                <RefreshCw size={14} strokeWidth={1.5} aria-hidden />
              </button>
              <button
                type="button"
                className="ib"
                onClick={explorer.collapseAll}
                aria-label="Collapse all"
                title="Collapse all"
              >
                <ChevronsDownUp size={14} strokeWidth={1.5} aria-hidden />
              </button>
            </div>
            {problem && (
              <p role="alert" className="banner-danger m-2">
                {problem}
              </p>
            )}
            {[list?.problem, list?.projectsProblem, ...(list?.projects.map((project) => project.problem) ?? [])].map(
              (text) =>
                text && (
                  <p key={text} role="alert" className="banner-danger m-2">
                    {text}
                  </p>
                ),
            )}
            {list && !items.length && <p className="help m-0 p-3">No connections yet.</p>}
            <ExplorerTree explorer={explorer} fetchJson={fetchJson} />
          </aside>
        )}
        <main className="flex min-w-[300px] flex-1 flex-col items-center justify-center gap-1 p-4 text-center">
          <h1 className="h m-0 text-[22px]">Nothing open</h1>
          <p className="help m-0">Connect in the explorer to see what is in a database.</p>
        </main>
      </div>

      <footer className="statusbar">
        {current && (
          <span className="flex items-center gap-1.5">
            <span className={`dot${live ? ' live' : ''}`} aria-hidden />
            {current.connection.name} ·{' '}
            {live ? versionLabel(current.connection.engine, live.serverVersion) : 'not connected'}
          </span>
        )}
        <span className="flex-1" />
        <span className="font-mono">{status}</span>
      </footer>

      {/* A modal dialog in a hidden page would show nothing and block everything. */}
      {shown && asking && (
        <ConnectQuestionDialogs
          key={asking.key}
          questions={attempts[asking.key]!.questions!}
          connection={asking.connection}
          onAnswer={(more) => explorer.connect(asking, { ...attempts[asking.key]!.answers, ...more })}
          onCancel={() => explorer.abandon(asking.key)}
          onDismissHostKey={() => explorer.abandon(asking.key)}
        />
      )}
    </div>
  );
}
