import { UnauthorizedException } from '@nestjs/common';
import type { RemoteHostPolicy } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CloudProblem } from '../app/cloud-problem';
import type { TeamHosts } from '../teams/team-hosts.service';
import { HostPolicyService, type HostPolicyRequest } from './host-policy.service';

class Delivery {
  static readonly host = randomUUID();
  static readonly key = 'k'.repeat(43);
  static readonly authorization = `Bearer ${Delivery.key}`;
  static readonly locks = { roomsDisabled: true, attendantDisabled: false };
  static readonly legacy: HostPolicyRequest = {
    version: undefined,
    skillInstalls: undefined,
    localSkills: undefined,
    directAccess: undefined,
    localModels: undefined,
  };

  readonly asked: string[][] = [];
  readonly service: HostPolicyService;

  constructor(policy: RemoteHostPolicy) {
    this.service = new HostPolicyService({
      policyFor: async (id: string, key: string) => {
        this.asked.push([id, key]);
        return { policy, revision: 7, requiredSkills: ['review'], skillInstalls: [] };
      },
    } as unknown as TeamHosts);
  }

  read(request: Partial<HostPolicyRequest> = {}) {
    return this.service.deliver(Delivery.host, Delivery.authorization, { ...Delivery.legacy, ...request });
  }
}

describe('HostPolicyService.deliver', () => {
  const off = { ...Delivery.locks, localModelsDisabled: true };

  it('sends an explicit ACP grant only to connectors that understand it', async () => {
    const delivery = new Delivery({ ...Delivery.locks, acpAllowed: true });
    await expect(delivery.read({ version: '2' })).resolves.toEqual({ policy: Delivery.locks, revision: 7 });
    await expect(delivery.read({ version: '2', acp: '1' })).resolves.toEqual({
      policy: { ...Delivery.locks, acpAllowed: true },
      revision: 7,
    });
  });

  it('serves the local-model switch only to a computer that asks for it', async () => {
    const delivery = new Delivery(off);
    await expect(delivery.read({ version: '2', localModels: '1' })).resolves.toEqual({ policy: off, revision: 7 });
    await expect(delivery.read({ version: '2' })).resolves.toEqual({ policy: Delivery.locks, revision: 7 });
    await expect(delivery.read({ version: '2', directAccess: '1' })).resolves.toEqual({
      policy: Delivery.locks,
      revision: 7,
    });
    await expect(delivery.read({ localModels: '1' })).resolves.toEqual(off);
    await expect(delivery.read()).resolves.toEqual(Delivery.locks);
    expect(delivery.asked[0]).toEqual([Delivery.host, Delivery.key]);
  });

  it('leaves the switch out while local models are allowed', async () => {
    await expect(new Delivery(Delivery.locks).read({ version: '2', localModels: '1' })).resolves.toEqual({
      policy: Delivery.locks,
      revision: 7,
    });
    await expect(
      new Delivery({ ...Delivery.locks, localModelsDisabled: false }).read({ version: '2', localModels: '1' }),
    ).resolves.toEqual({ policy: Delivery.locks, revision: 7 });
  });

  it('serves each optional lock to the capability that asked for it', async () => {
    const both = { ...off, directAccessLocked: true };
    const delivery = new Delivery(both);
    await expect(delivery.read({ version: '2', directAccess: '1', localModels: '1' })).resolves.toEqual({
      policy: both,
      revision: 7,
    });
    await expect(delivery.read({ version: '2', directAccess: '1' })).resolves.toEqual({
      policy: { ...Delivery.locks, directAccessLocked: true },
      revision: 7,
    });
    await expect(delivery.read({ version: '2', localModels: '1', localSkills: '1' })).resolves.toEqual({
      policy: off,
      revision: 7,
      requiredSkills: ['review'],
      skillInstalls: [],
    });
  });

  it('refuses a request without a connector key', async () => {
    const delivery = new Delivery(off);
    const refused = await delivery.service
      .deliver(Delivery.host, undefined, Delivery.legacy)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(UnauthorizedException);
    expect(CloudProblem.codeOf(refused as UnauthorizedException)).toBe('host.key-invalid');
    expect(delivery.asked).toEqual([]);
  });
});
