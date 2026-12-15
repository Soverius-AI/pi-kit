import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  LOCAL_USAGE_BATCH,
  LOCAL_USAGE_DAYS,
  LocalUsageBatchSchema,
  UsageDateRange,
  type LocalUsageBatch,
} from '@pi-kit/remote-protocol';
import { cloudUsageConsent } from '@pi-kit/service-host';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { EventLogRepository } from '../db/event-log.repository';
import { CloudLink } from './cloud-link';
import { sessionUsage } from './local-usage';

@Injectable()
export class CloudUsageSync implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CloudUsageSync.name);
  private readonly stop = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private unlink?: () => void;
  private unsubscribe?: () => void;
  private dirty = true;
  private after = 0;

  constructor(
    @Inject(CONFIG) private readonly config: Pick<BackendConfig, 'dataDir'>,
    @Inject(CloudLink) private readonly link: Pick<CloudLink, 'current' | 'onChange'>,
    @Inject(EventLogRepository) private readonly log: Pick<EventLogRepository, 'onRunChange' | 'completedSince'>,
  ) {}

  onModuleInit(): void {
    this.unlink = this.link.onChange(() => {
      this.after = 0;
      this.dirty = true;
    });
    this.unsubscribe = this.log.onRunChange((_, change) => {
      if (change === 'end') this.dirty = true;
    });
    void this.poll();
  }

  onModuleDestroy(): void {
    this.stop.abort();
    clearTimeout(this.timer);
    this.unsubscribe?.();
    this.unlink?.();
  }

  private async poll(): Promise<void> {
    try {
      await this.sync();
    } catch {
      this.dirty = true;
      if (!this.stop.signal.aborted) this.logger.warn('Could not send local usage totals. Will retry.');
    } finally {
      if (!this.stop.signal.aborted) this.timer = setTimeout(() => void this.poll(), 15_000).unref();
    }
  }

  async sync(): Promise<void> {
    const host = this.link.current.host;
    const allowed = () =>
      !this.stop.signal.aborted &&
      this.link.current.host === host &&
      !!host &&
      cloudUsageConsent(this.config.dataDir, host);
    if (!host || !allowed()) {
      this.after = 0;
      this.dirty = true;
      return;
    }
    if (!this.dirty) return;
    this.dirty = false;
    const through = Date.now();
    const from = UsageDateRange.offset(UsageDateRange.dayAt(through), 1 - LOCAL_USAGE_DAYS);
    const runs = await this.log.completedSince(UsageDateRange.midnight(from), this.after, through);
    const pending: LocalUsageBatch = [];
    const send = async () => {
      if (!allowed()) return false;
      const body = LocalUsageBatchSchema.parse(pending.splice(0, LOCAL_USAGE_BATCH));
      const response = await fetch(`${host.origin}/api/remote/cloud/hosts/${host.id}/local-usage`, {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: `Bearer ${host.key}`, 'content-type': 'application/json' },
        signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(30_000)]),
        body: JSON.stringify(body),
      });
      if (response.status !== 204) throw new Error('Local usage was not acknowledged.');
      return true;
    };
    for (let first = 0; first < runs.length;) {
      let end = first + 1;
      while (end < runs.length && runs[end].sessionPath === runs[first].sessionPath) end++;
      const group = runs.slice(first, end);
      first = end;
      if (!allowed()) return;
      try {
        pending.push(...(await sessionUsage(group, this.stop.signal)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      while (pending.length >= LOCAL_USAGE_BATCH) if (!(await send())) return;
    }
    if (pending.length && !(await send())) return;
    if (allowed()) this.after = through;
  }
}
