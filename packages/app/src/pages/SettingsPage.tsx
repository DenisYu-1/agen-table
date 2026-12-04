import { useState } from 'react';
import { THEMES, type Theme } from '@agentable/shared';
import { Eye, Plug } from 'lucide-react';
import type { FetchJson } from '../api.ts';
import { McpSettings } from '../components/McpSettings.tsx';
import { Brand, SearchField, ThemeButton } from '../components/TopBar.tsx';

const LABELS: Record<Theme, string> = { system: 'System', light: 'Light', dark: 'Dark' };

interface Props {
  fetchJson: FetchJson;
  theme: Theme;
  error: string;
  onTheme: (theme: Theme) => void;
  onToggleTheme: () => void;
  /** Where `onBack` leads. */
  back: 'home' | 'workbench';
  onBack: () => void;
}

/** The design's settings shell: Appearance (the theme) and MCP server (AI access). */
export function SettingsPage({ fetchJson, theme, error, onTheme, onToggleTheme, back, onBack }: Props) {
  const [section, setSection] = useState<'appearance' | 'mcp'>('appearance');
  const link = (id: typeof section) => ({
    type: 'button' as const,
    className: 'navlink',
    'aria-current': section === id ? ('page' as const) : undefined,
    onClick: () => setSection(id),
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="topbar">
        <Brand onClick={onBack} />
        <span className="vr" />
        <span className="h text-[17px]">Settings</span>
        <span className="flex-1" />
        <div className="w-[280px]">
          <SearchField label="Search settings" placeholder="Search settings" />
        </div>
        <ThemeButton onClick={onToggleTheme} />
        <button type="button" className="btn" onClick={onBack}>
          {back === 'home' ? 'Back to connections' : 'Back to workbench'}
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Settings sections"
          className="flex w-[232px] flex-none flex-col gap-px overflow-auto border-r border-divider px-2 py-3"
        >
          <span className="cap px-2.5 pt-3 pb-1">App</span>
          <button {...link('appearance')}>
            <Eye size={14} strokeWidth={1.5} className="text-accent-700" aria-hidden />
            Appearance
          </button>
          <span className="cap px-2.5 pt-3 pb-1">AI</span>
          <button {...link('mcp')}>
            <Plug size={14} strokeWidth={1.5} className="text-accent-700" aria-hidden />
            MCP server
          </button>
        </nav>
        <main className="min-w-0 flex-1 overflow-auto px-9 pt-6 pb-12">
          <div className="flex max-w-[900px] flex-col gap-7">
            {section === 'mcp' ? (
              <McpSettings fetchJson={fetchJson} />
            ) : (
              <Appearance theme={theme} error={error} onTheme={onTheme} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

function Appearance({ theme, error, onTheme }: Pick<Props, 'theme' | 'error' | 'onTheme'>) {
  return (
    <>
      <h1 className="h m-0 text-[30px]">Appearance</h1>
      <div>
        <div className="setrow">
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold">Theme</span>
            <span className="help">Follows the system unless you pick one.</span>
          </div>
          <div className="seg" role="group" aria-label="Theme">
            {THEMES.map((option) => (
              <button type="button" key={option} aria-pressed={option === theme} onClick={() => onTheme(option)}>
                {LABELS[option]}
              </button>
            ))}
          </div>
        </div>
        {error && (
          <p role="status" className="help m-0">
            {error}
          </p>
        )}
      </div>
    </>
  );
}
