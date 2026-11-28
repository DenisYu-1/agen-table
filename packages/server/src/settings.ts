import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEMES, type Settings } from '@agentable/shared';

const VERSION = 1;

/** `<dataDir>/settings.json`. */
export function settingsFile(dataDir: string) {
  const path = join(dataDir, 'settings.json');

  /** The file's content. A missing or damaged file counts as empty; one that cannot be read throws. */
  const stored = (): Record<string, unknown> => {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    try {
      return { ...(JSON.parse(text) as object) };
    } catch {
      return {};
    }
  };

  const toSettings = (data: Record<string, unknown>): Settings => ({
    theme: THEMES.find((theme) => theme === data.theme) ?? 'system',
  });

  return {
    read: (): Settings => toSettings(stored()),
    save(settings: Settings): Settings {
      const current = stored();
      if (typeof current.version === 'number' && current.version > VERSION) {
        // Fastify answers with the status code of the error it is thrown.
        throw Object.assign(new Error(`${path} was written by a newer version of Agentable; not overwritten`), {
          statusCode: 409,
        });
      }
      const data = { ...current, ...settings, version: VERSION };
      // Only its owner may look inside. A folder that already exists keeps its mode.
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      // Written aside and moved into place, so an interrupted write cannot leave half a file.
      writeFileSync(`${path}.tmp`, `${JSON.stringify(data, null, 2)}\n`);
      renameSync(`${path}.tmp`, path);
      return toSettings(data);
    },
  };
}
