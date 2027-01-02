import { describe, expect, it, vi } from 'vitest';
import { deferred } from '../testing';
import { InstanceController } from './instance.controller';

describe('instance persistence acknowledgments', () => {
  const operations = ['endpoint', 'saveDevice', 'revokeDevice'] as const;
  function request(operation: (typeof operations)[number], write: () => Promise<void>) {
    const controller = new InstanceController({ [operation]: write } as never, { setOrigin: write } as never);
    if (operation === 'endpoint') return controller.endpoint({ origin: 'https://owner.example' });
    if (operation === 'saveDevice') return controller.saveDevice({ id: 'device' } as never);
    return controller.revokeDevice('device');
  }

  it.each(operations)('%s waits for durable commit and rejects a failed write', async (operation) => {
    const commit = deferred();
    const write = vi.fn(() => commit.promise);
    const response = request(operation, write);
    let acknowledged = false;
    void response.then(() => {
      acknowledged = true;
    });
    await Promise.resolve();
    expect(write).toHaveBeenCalledOnce();
    expect(acknowledged).toBe(false);
    commit.resolve();
    await expect(response).resolves.toEqual(operation === 'revokeDevice' ? { revoked: true } : { saved: true });
    write.mockRejectedValueOnce(new Error('durable commit failed'));
    await expect(request(operation, write)).rejects.toThrow('durable commit failed');
  });
});
