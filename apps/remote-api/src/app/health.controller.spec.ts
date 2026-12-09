import { describe, expect, it } from 'vitest';
import type { CloudDatabase } from '../database/cloud-database';
import { CloudConfig } from './cloud-config';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  const database = (ready: boolean) => ({ ready: async () => ready }) as unknown as CloudDatabase;

  it('reports the released version the image was built with', () => {
    const controller = new HealthController(database(true), new CloudConfig({ PI_KIT_CLOUD_VERSION: '1.2.3' }));
    expect(controller.health()).toEqual({ status: 'ok', version: '1.2.3' });
  });

  it('reports liveness without a version for a build that has none', () => {
    expect(new HealthController(database(true), new CloudConfig({})).health()).toEqual({ status: 'ok' });
    expect(new HealthController(database(true), new CloudConfig({ PI_KIT_CLOUD_VERSION: '' })).health()).toEqual({
      status: 'ok',
    });
  });

  it('keeps readiness tied to the team database', async () => {
    await expect(new HealthController(database(true), new CloudConfig({})).ready()).resolves.toEqual({
      status: 'ready',
    });
    await expect(new HealthController(database(false), new CloudConfig({})).ready()).rejects.toMatchObject({
      status: 503,
    });
  });
});
