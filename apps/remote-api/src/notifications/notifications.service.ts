import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { RemoteNotificationDevice, RemoteOverview } from '@pi-kit/remote-protocol';
import { BearerToken } from '../app/bearer-token';
import { CloudProblem } from '../app/cloud-problem';
import { Digest } from '../app/digest';
import { RemoteAccessService } from '../identity/access.service';
import { RemoteOidcService } from '../identity/oidc.service';
import { NotificationDevices } from './notification-devices.service';
import type { NotificationDelivery, Wait } from './notification.repository';
import { PushProviders } from './push-providers';

export type MobileAccount = { session: string; subject: string; email: string };

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly waiting = new Map<string, Map<string, Wait>>();
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private rescan = false;
  private pruneAt = 0;
  private stopped = false;

  constructor(
    @Inject(NotificationDevices) private readonly devices: NotificationDevices,
    @Inject(PushProviders) private readonly providers: PushProviders,
    @Inject(RemoteOidcService) private readonly oidc: RemoteOidcService,
    @Inject(RemoteAccessService) private readonly access: RemoteAccessService,
  ) {}

  get platforms(): { ios: boolean; android: boolean } {
    return this.devices.enabled && this.oidc.publicOrigin ? this.providers.platforms : { ios: false, android: false };
  }

  onModuleInit(): void {
    if (!Object.values(this.platforms).some(Boolean)) return;
    this.timer = setInterval(() => this.sweep(), 5000);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.waiting.clear();
    await this.active;
  }

  mobileAccount(authorization: string | undefined): MobileAccount {
    const token = BearerToken.read(authorization);
    const identity = this.access.session(authorization, undefined);
    const principal = identity?.principal;
    if (!token || identity?.mode !== 'mobile' || !principal?.canAccessTeams || !principal.verifiedEmail)
      throw CloudProblem.unauthorized(
        'notification.mobile-session-required',
        'Sign in in the mobile app to manage notifications.',
      );
    return { session: Digest.sha256(token), subject: principal.subject, email: principal.verifiedEmail };
  }

  async register({ session, subject, email }: MobileAccount, device: RemoteNotificationDevice): Promise<void> {
    if (!this.platforms[device.platform])
      throw CloudProblem.unavailable(
        'notification.platform-unavailable',
        'Push notifications are unavailable for this platform.',
      );
    if (!(await this.devices.register(session, subject, email, device)))
      throw CloudProblem.unauthorized('identity.mobile-session-expired', 'The mobile session expired. Sign in again.');
  }

  unregister({ session }: MobileAccount): Promise<void> {
    return this.devices.remove(session);
  }

  observe(host: string, overview: RemoteOverview): void {
    if (!this.timer || this.stopped) return;
    const previous = this.waiting.get(host);
    const waiting = new Map<string, Wait>();
    let added = false;
    if (overview.state === 'online' && overview.canControl) {
      for (const { id, activity, attentionId } of overview.threads) {
        if (activity !== 'waiting' || !attentionId) continue;
        added ||= previous?.get(id)?.attention !== attentionId;
        waiting.set(id, { host, thread: id, attention: attentionId });
      }
    }
    if (waiting.size) this.waiting.set(host, waiting);
    else this.waiting.delete(host);
    if (added) this.sweep(true);
  }

  /** Send new questions immediately. Coalesce arrivals during delivery and keep the timer for retries. */
  private sweep(changed = false): void {
    if (this.stopped) return;
    if (this.active) {
      this.rescan ||= changed;
      return;
    }
    this.active = this.check()
      .catch((error: unknown) =>
        this.logger.warn(
          `Could not process mobile notification delivery (${error instanceof Error ? error.name : 'unknown'}).`,
        ),
      )
      .finally(() => {
        this.active = undefined;
        if (this.rescan) {
          this.rescan = false;
          this.sweep();
        }
      });
  }

  private async check(): Promise<void> {
    const origin = this.oidc.publicOrigin;
    if (!origin) return;
    if (Date.now() > this.pruneAt) {
      await this.devices.removeExpired();
      this.pruneAt = Date.now() + 60 * 60_000;
    }
    const waits = [...this.waiting.values()].flatMap((threads) => [...threads.values()]);
    if (!waits.length) return;
    const platforms = Object.entries(this.platforms)
      .filter(([, enabled]) => enabled)
      .map(([platform]) => platform);
    // Page by identity because completed deliveries disappear from the next query.
    let after: NotificationDelivery | undefined;
    while (!this.stopped) {
      const deliveries = await this.devices.due(waits, platforms, after);
      await Promise.allSettled(
        deliveries.map(async (delivery) => {
          const { host, thread, team, attention, platform, locale } = delivery;
          if (this.stopped || this.waiting.get(host)?.get(thread)?.attention !== attention) return;
          let token: string;
          try {
            token = this.devices.token(delivery);
          } catch {
            this.logger.warn('Could not read an encrypted notification token.');
            await this.devices.complete(delivery, 'failed');
            return;
          }
          const result = await this.providers.send(
            { platform, token },
            { type: 'pi-kit.session-attention', origin, team, host, thread },
            attention,
            locale,
          );
          await this.devices.complete(delivery, result);
        }),
      ).then((results) => {
        if (results.some(({ status }) => status === 'rejected'))
          this.logger.warn('Could not record mobile notification delivery.');
      });
      if (deliveries.length < NotificationDevices.PARALLEL_SENDS) break;
      after = deliveries.at(-1);
    }
  }
}
