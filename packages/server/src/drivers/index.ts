import type { Engine } from '@agentable/shared';
import type { Driver } from './driver.ts';
import { mysql } from './mysql.ts';
import { postgresql } from './postgresql.ts';
import { guarded } from './readOnly.ts';
import { sqlite } from './sqlite.ts';

const mysqlGuarded = guarded(mysql);

/** The Drivers to use: each refuses writes on a Read-only connection before its Engine sees them. */
export const DRIVERS: Record<Engine, Driver> = {
  mysql: mysqlGuarded,
  mariadb: mysqlGuarded,
  postgresql: guarded(postgresql),
  sqlite: guarded(sqlite),
};
