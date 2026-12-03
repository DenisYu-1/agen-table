/**
 * After a Migration file is made: run it with the Project's own command, which is stored in the data folder. The command
 * is shown and confirmed before each run, and its output and exit code are shown. Not offered (nothing is drawn) for a
 * Connection whose Tier is not `local` or `test`: the server says so, and refuses a run all the same.
 */
import { API_PATHS } from '@agentable/shared';
import type { MigrationRunResult, MigrationRunSettings } from '@agentable/shared/migrationRun';
import { useEffect, useId, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { Dialog } from './Dialog.tsx';

export function RunMigration({ fetchJson, project, connectionId }: { fetchJson: FetchJson; project: string; connectionId: string }) {
  const id = useId();
  const [settings, setSettings] = useState<MigrationRunSettings>();
  const [typed, setTyped] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MigrationRunResult>();
  const [problem, setProblem] = useState<string>();

  useEffect(() => {
    let current = true;
    (fetchJson(`${API_PATHS.schemaRun}?project=${encodeURIComponent(project)}&id=${encodeURIComponent(connectionId)}`) as Promise<MigrationRunSettings>).then(
      (found) => {
        if (!current) return;
        setSettings(found);
        setTyped(found.command);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [fetchJson, project, connectionId]);

  if (!settings?.offered) return null;
  const stored = settings.command;
  const save = () => {
    setProblem(undefined);
    (fetchJson(API_PATHS.schemaRun, { method: 'PUT', body: { project, command: typed } }) as Promise<{ command: string }>).then(
      ({ command }) => {
        setSettings({ ...settings, command });
        setTyped(command);
      },
      (failure) => setProblem(errorText(failure)),
    );
  };
  const run = () => {
    setAsking(false);
    setBusy(true);
    setResult(undefined);
    setProblem(undefined);
    (fetchJson(API_PATHS.schemaRun, { method: 'POST', body: { project, id: connectionId, command: stored } }) as Promise<MigrationRunResult>).then(
      (done) => {
        setBusy(false);
        setResult(done);
      },
      (failure) => {
        setBusy(false);
        setProblem(errorText(failure));
      },
    );
  };
  const ok = result?.exitCode === 0 && !result.problem;
  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0" aria-label="Run the Migration">
      <span className="cap">Run the Migration with your command</span>
      <div className="flex gap-1.5">
        <input
          className="input mono flex-1"
          aria-label="Run command"
          placeholder="./vendor/bin/sail artisan migrate"
          title="Kept on this machine only, never in the Project. Run in the Project's folder, without a shell."
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <button type="button" className="btn btn-sm" disabled={typed.trim() === stored} onClick={save}>
          Save command
        </button>
        <button type="button" className="btn btn-sm" disabled={!stored || typed.trim() !== stored || busy} onClick={() => setAsking(true)}>
          Run Migration
        </button>
      </div>
      {busy && (
        <p className="cap m-0" role="status">
          Running...
        </p>
      )}
      {problem && (
        <p role="alert" className="banner-danger m-0">
          {problem}
        </p>
      )}
      {result && (
        <div className="flex flex-col gap-1" aria-label="Migration result">
          <p role={ok ? 'status' : 'alert'} className={`m-0 ${ok ? 'cap' : 'banner-danger'}`}>
            {result.problem ?? (ok ? 'The command finished: exit code 0.' : `The command failed: exit code ${result.exitCode}.`)}
          </p>
          <pre aria-label="Command output" className="m-0 max-h-[30vh] overflow-auto font-mono text-[12px] whitespace-pre-wrap">
            {result.output || '(no output)'}
          </pre>
        </div>
      )}
      {asking && (
        <Dialog aria-labelledby={`${id}-title`} onClose={() => setAsking(false)}>
          <div className="flex flex-col gap-3 wrap-anywhere">
            <h2 id={`${id}-title`} className="h m-0 text-[20px]">
              Run this command?
            </h2>
            <p className="help m-0">It runs in the Project's folder, without a shell, as written:</p>
            <pre aria-label="Command" className="m-0 font-mono text-[12px] whitespace-pre-wrap">
              {stored}
            </pre>
            <p className="help m-0">{project}</p>
            <div className="flex justify-end gap-2">
              {/* First, so it has the focus on opening: Enter alone runs nothing. */}
              <button type="button" className="btn" onClick={() => setAsking(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={run}>
                Run
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </fieldset>
  );
}
