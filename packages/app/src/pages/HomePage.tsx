import { Settings } from 'lucide-react';
import { Brand, SearchField, ThemeButton } from '../components/TopBar.tsx';

interface Props {
  /** The server's name and version, or why it did not answer. */
  status: string;
  error: string;
  onToggleTheme: () => void;
  onSettings: () => void;
}

/** The design's home shell: groups, connections and details, all still empty. */
export function HomePage({ status, error, onToggleTheme, onSettings }: Props) {
  return (
    <div className="flex h-full min-h-[760px] min-w-[1120px] flex-col">
      <header className="topbar">
        <Brand />
        <span className="vr" />
        <nav aria-label="Primary" className="flex gap-0.5">
          <button type="button" className="navlink h-7! w-auto!" aria-current="page">
            Connections
          </button>
          <button type="button" className="navlink h-7! w-auto!" disabled title="Not built yet">
            Workbench
          </button>
        </nav>
        <div className="flex flex-1 justify-center">
          <div className="w-full max-w-[440px]">
            <SearchField label="Search connections" placeholder="Search connections, hosts, projects" kbd="⌘K" />
          </div>
        </div>
        <ThemeButton onClick={onToggleTheme} />
        <button type="button" className="ib" onClick={onSettings} aria-label="Settings" title="Settings">
          <Settings size={15} strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside aria-label="Groups" className="w-[236px] flex-none border-r border-divider" />
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex flex-none items-end px-6 pt-4.5 pb-3.5">
            <h1 className="h m-0 text-[28px]">Connections</h1>
          </div>
          <div className="flex min-h-0 flex-1">
            <div className="min-w-0 flex-1" />
            <aside aria-label="Connection details" className="w-[330px] flex-none border-l border-divider" />
          </div>
        </main>
      </div>

      <footer className="statusbar">
        {error && <span role="status">{error}</span>}
        <span className="flex-1" />
        <span className="font-mono">{status}</span>
      </footer>
    </div>
  );
}
