/** Edit form's "Create file": the previewed change as a file in the Project (plain SQL, a Migration), where and as named by the user. */
import { API_PATHS } from '@agentable/shared';
import type { SchemaChange } from '@agentable/shared/schemaDown';
import { DEFAULT_FORMAT, FILE_FORMATS, type FileFormat, type SqlFileRequest, type SqlFileResult, type SqlFileSettings } from '@agentable/shared/sqlFile';
import { useEffect, useState } from 'react';
import { errorText, type FetchJson } from '../api.ts';
import { RunMigration } from './RunMigration.tsx';

export function CreateSqlFile({
  fetchJson,
  project,
  connectionId,
  table,
  statements,
  change,
}: {
  fetchJson: FetchJson;
  /** The Connection the change is made on: its Tier says whether the Migration may be run. */
  connectionId?: string;
  /** The Project the Connection is in; a Personal connection has none, so no file goes anywhere. */
  project?: string;
  table: string;
  statements: string[];
  /** The change as data; the formats that undo it (Migrations) are made from it. */
  change?: SchemaChange;
}) {
  const [format, setFormat] = useState<FileFormat>(DEFAULT_FORMAT);
  const [settings, setSettings] = useState<SqlFileSettings>();
  const [where, setWhere] = useState<SqlFileResult>();
  const [done, setDone] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (project === undefined) return;
    let current = true;
    // Each format has its own folder and pattern, so the form waits for the ones of the format.
    setSettings(undefined);
    (fetchJson(`${API_PATHS.schemaFile}?project=${encodeURIComponent(project)}&format=${format}`) as Promise<SqlFileSettings>).then(
      (found) => current && setSettings(found),
      () => current && setSettings({ folder: '', pattern: '' }),
    );
    return () => {
      current = false;
    };
  }, [fetchJson, project, format]);

  const request = (create?: true): SqlFileRequest | undefined =>
    project === undefined || !settings ? undefined : { project, table, statements, format, ...(change && { change }), ...settings, ...(create && { create }) };

  // Where the file would go, as the folder, the pattern and the statements stand.
  const sent = JSON.stringify(request());
  useEffect(() => {
    const body = request();
    if (!body) return;
    let current = true;
    setDone(undefined);
    (fetchJson(API_PATHS.schemaFile, { method: 'POST', body }) as Promise<SqlFileResult>).then(
      (result) => current && (setWhere(result), setProblem(undefined)),
      (failure) => current && (setWhere(undefined), setProblem(errorText(failure))),
    );
    return () => {
      current = false;
    };
    // `sent` stands for the request.
  }, [fetchJson, sent]);

  if (project === undefined) {
    return <p className="cap m-0">A file is written into a Project: this connection is in none.</p>;
  }
  const create = () => {
    const body = request(true);
    if (!body) return;
    setBusy(true);
    (fetchJson(API_PATHS.schemaFile, { method: 'POST', body }) as Promise<SqlFileResult>).then(
      (result) => {
        setBusy(false);
        if (result.created) return setDone(result.relative);
        setWhere(result);
      },
      (failure) => {
        setBusy(false);
        setProblem(errorText(failure));
      },
    );
  };
  const shown = problem ?? where?.problem;
  const edit = (change: Partial<SqlFileSettings>) => settings && setSettings({ ...settings, ...change });
  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0" aria-label="File">
      <span className="cap">File in the Project</span>
      <select
        className="input"
        aria-label="Format"
        value={format}
        onChange={(event) => setFormat(event.target.value as FileFormat)}
      >
        {FILE_FORMATS.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
      <div className="flex gap-1.5">
        <input
          className="input mono flex-1"
          aria-label="Folder"
          placeholder="Folder in the Project"
          value={settings?.folder ?? ''}
          disabled={!settings}
          onChange={(event) => edit({ folder: event.target.value })}
        />
        <input
          className="input mono flex-1"
          aria-label="Filename pattern"
          placeholder="{timestamp}_{name}"
          title="Tokens: {timestamp} {date} {sequence} {sequence:6} {name}"
          value={settings?.pattern ?? ''}
          disabled={!settings}
          onChange={(event) => edit({ pattern: event.target.value })}
        />
      </div>
      <div className="flex items-center gap-2">
        <span className="mono min-w-0 flex-1 text-[12px]" aria-label="File path" role="status">
          {done ? `Created ${done}` : shown ? '' : where?.relative}
          {!done && where?.exists && ' (already there, so it is not written over)'}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={!statements.length || !where?.relative || !!where.exists || !!shown || busy || !!done}
          onClick={create}
        >
          Create file
        </button>
      </div>
      {shown && (
        <p role="alert" className="banner-danger m-0">
          {shown}
        </p>
      )}
      {/* Only a Migration is run by a tool's command; plain SQL is applied by the app. */}
      {done && format !== DEFAULT_FORMAT && connectionId !== undefined && (
        <RunMigration fetchJson={fetchJson} project={project} connectionId={connectionId} />
      )}
    </fieldset>
  );
}
