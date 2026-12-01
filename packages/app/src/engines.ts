import type { Engine } from '@agentable/shared';

/** How each Engine is shown, and the port a new Connection starts with. SQLite, a file, has none. */
export const ENGINE_INFO: Record<Engine, { name: string; abbr: string; note: string; port?: number }> = {
  mysql: { name: 'MySQL', abbr: 'My', note: '5.7, 8.x, Aurora, PlanetScale', port: 3306 },
  mariadb: { name: 'MariaDB', abbr: 'Ma', note: '10.x and 11.x', port: 3306 },
  postgresql: { name: 'PostgreSQL', abbr: 'Pg', note: '12 to 17, Supabase, Neon, RDS', port: 5432 },
  sqlite: { name: 'SQLite', abbr: 'Lt', note: 'A file on disk, read and write' },
};

/** The Engine and the number in what its server said it is, such as `MariaDB 11.8.2`. */
export const versionLabel = (engine: Engine, serverVersion: string) =>
  `${ENGINE_INFO[engine].name} ${serverVersion.match(/\d+(\.\d+)+/)?.[0] ?? serverVersion}`;
