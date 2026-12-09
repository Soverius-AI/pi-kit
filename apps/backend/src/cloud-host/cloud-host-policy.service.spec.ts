import { NotFoundException } from '@nestjs/common';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROOMS_SETTING_KEY } from '@pi-kit/protocol';
import type { BackendConfig } from '../app/config';
import { DatabaseService } from '../db/database.service';
import { MetaRepository } from '../db/meta.repository';
import { DesktopBridge } from '../desktop/desktop-bridge';
import { CloudHostPolicy } from './cloud-host-policy.service';
import { CloudLink } from './cloud-link';
import { CloudSkills } from './cloud-skills.service';

describe('Managed host policy while Cloud is unavailable', () => {
  const host = {
    origin: 'https://cloud.example.test',
    id: '5987f389-cc70-4bbd-95b3-d7a7798fb180',
    key: 'a'.repeat(43),
  };
  const locks = { roomsDisabled: true, attendantDisabled: true };
  let dataDir: string;
  let service: CloudHostPolicy;
  const lockDirectAccess = vi.fn(async (_locked: unknown) => undefined);
  const desktop = {
    hostRequest: (type: string, payload: { locked?: boolean }) =>
      type === 'direct-access' ? lockDirectAccess(payload.locked) : Promise.reject(new Error(type)),
  } as unknown as DesktopBridge;

  beforeEach(async () => {
    lockDirectAccess.mockClear();
    dataDir = await mkdtemp(join(tmpdir(), 'pi-kit-host-policy-'));
    const config = { dataDir, managedHost: host } as BackendConfig;
    service = new CloudHostPolicy(
      config,
      new CloudLink(config, new DesktopBridge()),
      new CloudSkills(config),
      { overlay: vi.fn() } as unknown as MetaRepository,
      desktop,
    );
  });

  afterEach(async () => {
    service.onModuleDestroy();
    vi.restoreAllMocks();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('keeps new hosts pending until they receive their required-skill list', async () => {
    await service.onModuleInit();
    expect(service.status).toMatchObject({ sync: 'pending', policy: locks });
    expect(() => service.localSkills()).toThrow('sync the team’s required skills');
  });

  it('applies the policy the connector hands over and answers with the receipt Cloud expects', async () => {
    await service.onModuleInit();
    const changed = vi.fn();
    service.onChanged(changed);
    const next = { policy: locks, revision: 5, requiredSkills: ['engineering'] };
    await expect(service.apply(next)).resolves.toEqual({ changed: true, receipt: { revision: 5, localSkills: true } });
    expect(service.status).toMatchObject({ ...next, sync: 'current' });
    expect(service.localSkills()?.requiredSkills).toEqual(['engineering']);
    expect(JSON.parse(await readFile(join(dataDir, 'cloud-host-policy.json'), 'utf8'))).toEqual({
      origin: host.origin,
      id: host.id,
      ...next,
    });
    await expect(service.apply(next)).resolves.toMatchObject({ changed: false });
    expect(changed).toHaveBeenCalledOnce();
  });

  it('answers a policy without a revision with no receipt', async () => {
    await service.onModuleInit();
    await expect(service.apply({ policy: locks })).resolves.toEqual({ changed: true });
  });

  it('retains the saved requirements when the relay returns an older revision', async () => {
    const snapshot = { policy: locks, revision: 5, requiredSkills: ['engineering'] };
    await writeFile(
      join(dataDir, 'cloud-host-policy.json'),
      JSON.stringify({ origin: host.origin, id: host.id, ...snapshot }),
    );
    await service.onModuleInit();
    await expect(service.apply({ policy: locks, revision: 4, requiredSkills: [] })).rejects.toThrow(
      'Cloud returned an older host policy.',
    );
    await expect(service.apply({ policy: locks, revision: 6 })).rejects.toThrow('Cloud returned an older host policy.');
    expect(service.status).toMatchObject({ ...snapshot, sync: 'cached' });
    expect(service.localSkills()?.requiredSkills).toEqual(['engineering']);
  });

  it('shows the policy as cached once the connector has stopped refreshing it', async () => {
    await service.onModuleInit();
    await service.apply({ policy: locks, revision: 5 });
    expect(service.status?.sync).toBe('current');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CloudHostPolicy.staleAfterMs);
    expect(service.status?.sync).toBe('cached');
  });

  it('ignores a cache written for another Cloud or host', async () => {
    await writeFile(
      join(dataDir, 'cloud-host-policy.json'),
      JSON.stringify({ origin: 'https://other.example.test', id: host.id, policy: locks, revision: 9 }),
    );
    await service.onModuleInit();
    expect(service.status).toMatchObject({ sync: 'pending' });
  });

  it('reports the saved direct access lock at start and each later change once', async () => {
    await writeFile(
      join(dataDir, 'cloud-host-policy.json'),
      JSON.stringify({
        origin: host.origin,
        id: host.id,
        policy: { ...locks, directAccessLocked: true },
        revision: 5,
      }),
    );
    await service.onModuleInit();
    expect(lockDirectAccess.mock.calls).toEqual([[true]]);
    await service.apply({ policy: { ...locks, directAccessLocked: true }, revision: 5 });
    expect(lockDirectAccess.mock.calls).toEqual([[true]]);
    await service.apply({ policy: locks, revision: 6 });
    expect(lockDirectAccess.mock.calls).toEqual([[true], [false]]);
    expect(service.status?.policy.directAccessLocked).toBeUndefined();
  });

  it('allows local models until the team turns them off, and remembers the switch across restarts', async () => {
    await service.onModuleInit();
    expect(service.localModelsDisabled).toBe(false);
    await service.apply({ policy: locks, revision: 5 });
    expect(service.localModelsDisabled).toBe(false);
    await service.apply({ policy: { ...locks, localModelsDisabled: true }, revision: 6 });
    expect(service.localModelsDisabled).toBe(true);
    const config = { dataDir, managedHost: host } as BackendConfig;
    const restarted = new CloudHostPolicy(
      config,
      new CloudLink(config, new DesktopBridge()),
      new CloudSkills(config),
      { overlay: vi.fn() } as unknown as MetaRepository,
      desktop,
    );
    await restarted.onModuleInit();
    restarted.onModuleDestroy();
    expect(restarted.localModelsDisabled).toBe(true);
    await service.apply({ policy: locks, revision: 7 });
    expect(service.localModelsDisabled).toBe(false);
  });

  it('refuses a policy on a host that is not linked to Cloud', async () => {
    const config = { dataDir } as BackendConfig;
    const unlinked = new CloudHostPolicy(
      config,
      new CloudLink(config, new DesktopBridge()),
      new CloudSkills(config),
      { overlay: vi.fn() } as unknown as MetaRepository,
      desktop,
    );
    await expect(unlinked.apply({ policy: locks, revision: 1 })).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('Cloud host policy when the computer is linked and unlinked while the backend runs', () => {
  const host = {
    origin: 'https://cloud.example.test',
    id: '5987f389-cc70-4bbd-95b3-d7a7798fb180',
    key: 'a'.repeat(43),
  };
  const locks = { roomsDisabled: true, attendantDisabled: true };
  const attendant = { enabled: true, followUpSuggestions: true };
  let dataDir: string;
  let link: CloudLink;
  let service: CloudHostPolicy;
  const lockDirectAccess = vi.fn(async (_locked: unknown) => undefined);
  const desktop = {
    hostRequest: (type: string, payload: { locked?: boolean }) =>
      type === 'direct-access' ? lockDirectAccess(payload.locked) : Promise.reject(new Error(type)),
  } as unknown as DesktopBridge;
  const changed = vi.fn();

  beforeEach(async () => {
    lockDirectAccess.mockClear();
    changed.mockClear();
    dataDir = await mkdtemp(join(tmpdir(), 'pi-kit-host-policy-'));
    const config = { dataDir } as BackendConfig;
    link = new CloudLink(config, new DesktopBridge());
    service = new CloudHostPolicy(
      config,
      link,
      new CloudSkills(config),
      { overlay: vi.fn() } as unknown as MetaRepository,
      desktop,
    );
    service.onChanged(changed);
    await service.onModuleInit();
  });

  afterEach(async () => {
    service.onModuleDestroy();
    vi.restoreAllMocks();
    await rm(dataDir, { recursive: true, force: true });
  });

  it('is pending after a link without a saved policy, exactly as on a cold start', async () => {
    expect(service.status).toBeUndefined();
    link.replace({ host });
    expect(service.status).toMatchObject({ sync: 'pending', policy: locks });
    expect(service.effectiveValue(ROOMS_SETTING_KEY, true)).toBe(false);
    expect(() => service.localSkills()).toThrow('sync the team’s required skills');
    expect(changed).toHaveBeenCalledOnce();
    await expect(service.apply({ policy: locks, revision: 1 })).resolves.toMatchObject({ changed: true });
    expect(lockDirectAccess.mock.calls).toEqual([[false]]);
  });

  it('loads the policy saved for that Cloud and computer when it is linked', async () => {
    const saved = { policy: { ...locks, directAccessLocked: true }, revision: 5, requiredSkills: ['engineering'] };
    await writeFile(
      join(dataDir, 'cloud-host-policy.json'),
      JSON.stringify({ origin: host.origin, id: host.id, ...saved }),
    );
    link.replace({ host });
    await vi.waitFor(() => expect(service.status).toMatchObject({ ...saved, sync: 'cached' }));
    expect(service.localSkills()?.requiredSkills).toEqual(['engineering']);
    await vi.waitFor(() => expect(lockDirectAccess.mock.calls).toEqual([[true]]));
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('ignores a policy saved for another computer when it is linked', async () => {
    await writeFile(
      join(dataDir, 'cloud-host-policy.json'),
      JSON.stringify({ origin: host.origin, id: crypto.randomUUID(), policy: locks, revision: 9 }),
    );
    link.replace({ host });
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(service.status).toMatchObject({ sync: 'pending' });
    expect(lockDirectAccess).not.toHaveBeenCalled();
  });

  it('drops the policy on unlink, so Rooms and the attendant follow the owner’s settings and direct access is unlocked', async () => {
    link.replace({ host });
    await service.apply({ policy: { ...locks, directAccessLocked: true, localModelsDisabled: true }, revision: 5 });
    expect(lockDirectAccess.mock.calls).toEqual([[true]]);
    expect(service.effectiveValue(ROOMS_SETTING_KEY, true)).toBe(false);
    expect(service.effectiveValue('attendant', attendant)).toMatchObject({ enabled: false });
    changed.mockClear();

    link.replace({});
    expect(service.status).toBeUndefined();
    expect(service.localSkills()).toBeUndefined();
    expect(service.localModelsDisabled).toBe(false);
    expect(service.effectiveValue(ROOMS_SETTING_KEY, true)).toBe(true);
    expect(service.effectiveValue('attendant', attendant)).toEqual(attendant);
    expect(() => service.assertWritable(ROOMS_SETTING_KEY)).not.toThrow();
    expect(changed).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(lockDirectAccess.mock.calls).toEqual([[true], [false]]));
    await expect(service.apply({ policy: locks, revision: 6 })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a policy that was still being saved when the computer was unlinked', async () => {
    link.replace({ host });
    const applying = service.apply({ policy: locks, revision: 5 });
    link.replace({});
    await expect(applying).rejects.toBeInstanceOf(NotFoundException);
    expect(service.status).toBeUndefined();
  });

  it('starts pending again when the computer is linked to another Cloud computer', async () => {
    link.replace({ host });
    await service.apply({ policy: { ...locks, directAccessLocked: true }, revision: 5, requiredSkills: [] });
    changed.mockClear();
    link.replace({ host: { ...host, id: crypto.randomUUID() } });
    expect(service.status).toMatchObject({ sync: 'pending', policy: locks });
    expect(service.status?.revision).toBeUndefined();
    expect(changed).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(lockDirectAccess.mock.calls).toEqual([[true], [false]]));
  });

  it('checks the team’s skills only while the computer is linked', async () => {
    vi.useFakeTimers();
    try {
      const reconcile = vi.spyOn(CloudSkills.prototype, 'reconcile').mockResolvedValue(true);
      await vi.advanceTimersByTimeAsync(CloudHostPolicy.tendIntervalMs * 2);
      expect(reconcile).not.toHaveBeenCalled();
      link.replace({ host });
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
      await vi.advanceTimersByTimeAsync(CloudHostPolicy.tendIntervalMs * 2);
      expect(reconcile).toHaveBeenCalledTimes(2);
      link.replace({});
      await vi.advanceTimersByTimeAsync(CloudHostPolicy.tendIntervalMs * 2);
      expect(reconcile).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Cloud host policy over the stored settings', () => {
  const host = {
    origin: 'https://cloud.example.test',
    id: '5987f389-cc70-4bbd-95b3-d7a7798fb180',
    key: 'a'.repeat(43),
  };
  const roomsOff = { roomsDisabled: true, attendantDisabled: false };
  let dataDir: string;
  let database: DatabaseService;
  const services: CloudHostPolicy[] = [];

  class Computer {
    readonly meta = new MetaRepository(database);
    readonly answers: ((link: unknown) => void)[] = [];
    readonly policy: CloudHostPolicy;

    constructor(config: Pick<BackendConfig, 'managedHost'> = {}, answer?: 'later') {
      const bridge = {
        hostRequest: (type: string) =>
          type === 'cloud-link' && answer ? new Promise((resolve) => this.answers.push(resolve)) : Promise.resolve(),
        onHostEvent: () => () => undefined,
      } as unknown as DesktopBridge;
      const settings = { dataDir, ...config } as BackendConfig;
      this.policy = new CloudHostPolicy(
        settings,
        new CloudLink(settings, bridge),
        new CloudSkills(settings),
        this.meta,
        bridge,
      );
      services.push(this.policy);
    }

    static async saved(policy: object): Promise<void> {
      await writeFile(
        join(dataDir, 'cloud-host-policy.json'),
        JSON.stringify({ origin: host.origin, id: host.id, policy }),
      );
    }
  }

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'pi-kit-host-policy-'));
    database = await DatabaseService.create({ dataDir });
    await new MetaRepository(database).setSetting(ROOMS_SETTING_KEY, true);
  });

  afterEach(async () => {
    for (const service of services.splice(0)) service.onModuleDestroy();
    await database.onApplicationShutdown();
    await rm(dataDir, { recursive: true, force: true });
  });

  it.each([
    ['an applied', async (computer: Computer) => void (await computer.policy.apply({ policy: roomsOff }))],
    ['a pending', async () => undefined],
  ])('reads Rooms as off under %s policy although the owner switched them on', async (_, arrange) => {
    const computer = new Computer({ managedHost: host });
    await arrange(computer);
    expect(await computer.meta.getSetting(ROOMS_SETTING_KEY)).toBe(false);
    expect((await computer.meta.allSettings())[ROOMS_SETTING_KEY]).toBe(false);
    await expect(computer.meta.setSetting(ROOMS_SETTING_KEY, true)).rejects.toThrow('managed by pi-kit Cloud');
    expect(await new MetaRepository(database).getSetting(ROOMS_SETTING_KEY)).toBe(true);
  });

  it('reads Rooms as off under the policy saved by an earlier run, without a call to start it', async () => {
    await Computer.saved(roomsOff);
    const computer = new Computer({ managedHost: host });
    expect(await computer.meta.getSetting(ROOMS_SETTING_KEY)).toBe(false);
    expect(computer.policy.status?.sync).toBe('cached');
  });

  it('leaves the owner’s Rooms switch alone on a computer that is not linked, and when the team leaves Rooms on', async () => {
    expect(await new Computer().meta.getSetting(ROOMS_SETTING_KEY)).toBe(true);
    const computer = new Computer({ managedHost: host });
    await computer.policy.apply({ policy: { roomsDisabled: false, attendantDisabled: true } });
    expect(await computer.meta.getSetting(ROOMS_SETTING_KEY)).toBe(true);
  });

  it('answers a settings read only once the service host said whether the computer is linked, then under the saved policy', async () => {
    await Computer.saved(roomsOff);
    const computer = new Computer({}, 'later');
    const answered: unknown[] = [];
    const reading = computer.meta.getSetting(ROOMS_SETTING_KEY).then((value) => answered.push(value));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(answered).toEqual([]);
    for (const answer of computer.answers) answer({ ...host, workspaceRoot: join(dataDir, 'workspaces') });
    await reading;
    expect(answered).toEqual([false]);
  });

  it('tells those who follow the settings once the saved policy is loaded, whichever way the link arrived', async () => {
    await Computer.saved(roomsOff);
    for (const computer of [new Computer({ managedHost: host }), new Computer({}, 'later')]) {
      const seen: (string | undefined)[] = [];
      computer.policy.onChanged(() => seen.push(computer.policy.status?.sync));
      for (const answer of computer.answers) answer({ ...host, workspaceRoot: join(dataDir, 'workspaces') });
      await computer.policy.ready;
      await vi.waitFor(() => expect(seen.at(-1)).toBe('cached'));
    }
  });
});
