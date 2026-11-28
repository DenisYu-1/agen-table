import { ENGINES } from '@agentable/shared';
import { describe, expect, it } from 'vitest';
import { DRIVERS } from '../src/drivers/index.ts';

describe('the Drivers', () => {
  it('declare what their Engine can do', () => {
    const can = Object.fromEntries(
      ENGINES.map((engine) => [
        engine,
        Object.entries(DRIVERS[engine].capabilities).flatMap(([name, has]) => (has ? [name] : [])),
      ]),
    );
    expect(can).toEqual({
      mysql: ['triggers', 'events', 'routines', 'grants', 'tls', 'ssh'],
      mariadb: ['triggers', 'events', 'routines', 'grants', 'tls', 'ssh'],
      postgresql: ['schemas', 'triggers', 'routines', 'grants', 'tls', 'ssh'],
      sqlite: ['triggers'],
    });
  });

  it('share one Driver for MySQL and MariaDB', () => {
    expect(DRIVERS.mariadb).toBe(DRIVERS.mysql);
  });
});
