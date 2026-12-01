import { join } from 'node:path';
import { THEMES, type Settings } from '@agentable/shared';
import { newerVersionError, readText, writeJson } from './jsonFile.ts';

const VERSION = 1;

/** `<dataDir>/settings.json`. */
export function settingsFile(dataDir: string) {
  const path = join(dataDir, 'settings.json');

  /** The file's content. A missing or damaged file counts as empty; one that cannot be read throws. */
  const stored = (): Record<string, unknown> => {
    const text = readText(path);
    if (text === undefined) return {};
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
      if (typeof current.version === 'number' && current.version > VERSION) throw newerVersionError(path);
      const data = { ...current, ...settings, version: VERSION };
      writeJson(path, data);
      return toSettings(data);
    },
  };
}
