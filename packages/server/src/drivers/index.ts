import type { Engine } from '@agentable/shared';
import type { Driver } from './driver.ts';
import { mysql } from './mysql.ts';
import { postgresql } from './postgresql.ts';
import { sqlite } from './sqlite.ts';

export const DRIVERS: Record<Engine, Driver> = { mysql, mariadb: mysql, postgresql, sqlite };
