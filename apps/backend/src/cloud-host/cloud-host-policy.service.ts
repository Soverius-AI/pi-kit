import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ROOMS_SETTING_KEY } from '@pi-kit/protocol';
import {
  CLOUD_HOST_POLICY_SETTING,
  CloudHostPolicyPushSchema,
  type CloudHostPolicyApplied,
  type CloudHostPolicyPush,
  type CloudHostPolicyStatus,
  type RemoteHostPolicy,
  type RemoteRequiredSkills,
} from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { MetaRepository, type SettingsOverlay } from '../db/meta.repository';
import { DesktopBridge } from '../desktop/desktop-bridge';
import { CloudLink, type CloudLinkState } from './cloud-link';
import { CloudSkills } from './cloud-skills.service';

const pendingPolicy: RemoteHostPolicy = { roomsDisabled: true, attendantDisabled: true };
const cacheSchema = CloudHostPolicyPushSchema.extend({ origin: z.string(), id: z.uuid() });
type LinkedHost = NonNullable<CloudLinkState['host']>;

@Injectable()
export class CloudHostPolicy implements OnModuleInit, OnModuleDestroy, SettingsOverlay {
  static readonly staleAfterMs = 15_000;
  static readonly tendIntervalMs = 5000;
  static readonly DIRECT_ACCESS = 'direct-access';
  readonly keys = [ROOMS_SETTING_KEY, 'attendant', CLOUD_HOST_POLICY_SETTING];
  private readonly logger = new Logger(CloudHostPolicy.name);
  private readonly shutdown = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private snapshot?: CloudHostPolicyPush;
  private appliedAt = 0;
  private reportedLock?: boolean;
  private readonly listeners = new Set<() => void>();
  private settled?: Promise<void>;

  constructor(
    @Inject(CONFIG) private readonly config: Pick<BackendConfig, 'dataDir'>,
    private readonly link: CloudLink,
    private readonly skills: CloudSkills,
    meta: MetaRepository,
    private readonly desktop: DesktopBridge,
  ) {
    meta.overlay(this);
    link.onChange((next, previous) => this.follow(next.host, previous.host));
  }

  get ready(): Promise<void> {
    return (this.settled ??= this.settle());
  }

  get status(): CloudHostPolicyStatus | undefined {
    if (!this.link.current.host) return undefined;
    const snapshot = this.snapshot;
    return {
      policy: snapshot?.policy ?? pendingPolicy,
      sync: !snapshot ? 'pending' : Date.now() - this.appliedAt < CloudHostPolicy.staleAfterMs ? 'current' : 'cached',
      revision: snapshot?.revision,
      requiredSkills: snapshot?.requiredSkills,
    };
  }

  get localModelsDisabled(): boolean {
    return !!this.snapshot?.policy.localModelsDisabled;
  }

  localSkills(): RemoteRequiredSkills | undefined {
    if (!this.link.current.host) return undefined;
    const snapshot = this.snapshot;
    if (snapshot?.requiredSkills === undefined)
      throw new ServiceUnavailableException(
        'Connect to pi-kit Cloud to sync the team’s required skills before starting work.',
      );
    return { requiredSkills: snapshot.requiredSkills, skillInstalls: snapshot.skillInstalls };
  }

  onModuleInit(): Promise<void> {
    return this.ready;
  }

  private async settle(): Promise<void> {
    await this.link.ready;
    const host = this.link.current.host;
    if (host && (await this.resume(host))) this.announce();
  }

  private follow(next: LinkedHost | undefined, previous: LinkedHost | undefined): void {
    if (!next === !previous) return;
    if (!next) {
      this.snapshot = undefined;
      clearTimeout(this.timer);
    }
    this.announce();
    void (next
      ? this.resume(next).then((cached) => {
          if (cached) this.announce();
        })
      : this.reportDirectAccess());
  }

  private async resume(host: LinkedHost): Promise<boolean> {
    let saved: CloudHostPolicyPush | undefined;
    try {
      const { id, origin, ...cached } = cacheSchema.parse(JSON.parse(await readFile(this.cachePath, 'utf8')));
      if (id === host.id && origin === host.origin) saved = cached;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        this.logger.warn('Could not read the cached Cloud policy.');
    }
    if (this.link.current.host !== host) return false;
    const cached = !!saved && !this.snapshot;
    if (cached) this.snapshot = saved;
    await this.reportDirectAccess();
    this.tend();
    return cached;
  }

  private announce(): void {
    for (const listener of this.listeners) listener();
  }

  async apply(next: CloudHostPolicyPush): Promise<CloudHostPolicyApplied> {
    const host = this.link.current.host;
    if (!host) throw new NotFoundException();
    const previous = this.snapshot;
    if (
      (previous?.requiredSkills !== undefined && next.requiredSkills === undefined) ||
      (previous?.revision !== undefined && (next.revision === undefined || next.revision < previous.revision))
    )
      throw new ConflictException('Cloud returned an older host policy.');
    const changed = JSON.stringify(previous) !== JSON.stringify(next);
    if (changed) {
      const tmp = `${this.cachePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify({ origin: host.origin, id: host.id, ...next }), { mode: 0o600 });
        await rename(tmp, this.cachePath);
      } finally {
        await rm(tmp, { force: true });
      }
    }
    if (this.link.current.host !== host) throw new NotFoundException();
    this.snapshot = next;
    this.appliedAt = Date.now();
    if (changed) this.announce();
    await this.reportDirectAccess();
    const ready = await this.skills.reconcile(next.skillInstalls ?? [], this.shutdown.signal);
    return {
      changed,
      ...(ready && next.revision !== undefined
        ? {
            receipt: {
              revision: next.revision,
              ...(next.skillInstalls?.length ? { skillsInstalled: true as const } : {}),
              ...(next.requiredSkills !== undefined ? { localSkills: true as const } : {}),
            },
          }
        : {}),
    };
  }

  private tend(): void {
    clearTimeout(this.timer);
    if (this.shutdown.signal.aborted || !this.link.current.host) return;
    this.timer = setTimeout(() => {
      void this.skills
        .reconcile(this.snapshot?.skillInstalls ?? [], this.shutdown.signal)
        .catch(() => this.logger.warn('Could not check the required team skills.'))
        .finally(() => this.tend());
    }, CloudHostPolicy.tendIntervalMs).unref();
  }

  private async reportDirectAccess(): Promise<void> {
    if (this.link.current.host && !this.snapshot) return;
    const locked = !!this.snapshot?.policy.directAccessLocked;
    if (this.reportedLock === locked) return;
    try {
      await this.desktop.hostRequest(CloudHostPolicy.DIRECT_ACCESS, { locked });
      this.reportedLock = locked;
    } catch {
      this.logger.warn('Could not apply the team’s direct access setting.');
    }
  }

  onModuleDestroy(): void {
    this.shutdown.abort();
    clearTimeout(this.timer);
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  effectiveValue(key: string, value: unknown): unknown {
    if (key === CLOUD_HOST_POLICY_SETTING) return this.status;
    if (key === ROOMS_SETTING_KEY && this.status?.policy.roomsDisabled) return false;
    if (key === 'attendant' && this.status?.policy.attendantDisabled) {
      const stored = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      return { ...stored, enabled: false, followUpSuggestions: false };
    }
    return value;
  }

  assertWritable(key: string): void {
    if (
      key === CLOUD_HOST_POLICY_SETTING ||
      (key === ROOMS_SETTING_KEY && this.status?.policy.roomsDisabled) ||
      (key === 'attendant' && this.status?.policy.attendantDisabled)
    ) {
      throw new ForbiddenException('This setting is managed by pi-kit Cloud.');
    }
  }

  private get cachePath(): string {
    return join(this.config.dataDir, 'cloud-host-policy.json');
  }
}
