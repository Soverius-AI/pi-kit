import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { CloudLocale, RemoteNotificationDevice } from '@pi-kit/remote-protocol';
import { Digest } from '../app/digest';
import { CloudDatabase } from '../database/cloud-database';
import { CloudAccountsService } from '../identity/cloud-accounts.service';
import { SessionRecordsService } from '../identity/session-records.service';
import { TeamHosts } from '../teams/team-hosts.service';
import { TeamVaultService, type TeamVault } from '../teams/team-vault.service';
import { NotificationRepository, type NotificationDelivery, type Wait } from './notification.repository';
import type { PushResult } from './push-providers';

@Injectable()
export class NotificationDevices implements OnModuleInit {
  static readonly ENROLLMENT_DAYS = 30;
  static readonly DEVICES_PER_ACCOUNT = 8;
  static readonly DELIVERY_ATTEMPTS = 3;
  static readonly RETRY_SECONDS = 30;
  static readonly DUE_BATCH = 32;

  constructor(
    @Inject(NotificationRepository) private readonly devices: NotificationRepository,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
    @Inject(TeamVaultService) private readonly vault: TeamVaultService,
    @Inject(SessionRecordsService) private readonly sessions: SessionRecordsService,
    @Inject(CloudAccountsService) private readonly accounts: CloudAccountsService,
    @Inject(TeamHosts) private readonly hosts: TeamHosts,
  ) {}

  get enabled(): boolean {
    return this.database.enabled && !!this.vault.current;
  }

  onModuleInit(): void {
    this.sessions.onRevoke((tx, digest) => this.devices.removeSession(tx, digest));
  }

  async register(session: string, subject: string, email: string, { platform, token }: RemoteNotificationDevice) {
    const id = Digest.sha256(platform + ':' + token);
    const sealedToken = this.requireVault().seal(subject, 'notification:' + id, token);
    return this.database.transaction(async (tx) => {
      await this.sessions.lock(tx, session);
      await this.accounts.lockEmail(tx, subject, 'update');
      await this.devices.removeOthers(tx, session, id);
      const live = await this.sessions.live(tx, session);
      if (live)
        await this.devices.enroll(tx, {
          id,
          subject,
          email,
          sessionDigest: session,
          platform,
          sealedToken,
          days: NotificationDevices.ENROLLMENT_DAYS,
        });
      await this.devices.keepLatest(tx, subject, NotificationDevices.DEVICES_PER_ACCOUNT);
      return live;
    });
  }

  async remove(session: string): Promise<void> {
    if (!this.database.enabled) return;
    await this.database.transaction(async (tx) => {
      await this.sessions.lock(tx, session);
      await this.devices.removeSession(tx, session);
    });
  }

  removeExpired(): Promise<void> {
    return this.devices.removeExpired();
  }

  async due(waits: Wait[], platforms: string[]): Promise<(NotificationDelivery & { locale?: CloudLocale })[]> {
    const members = await this.hosts.recipients([...new Set(waits.map(({ host }) => host))], ['owner', 'operator']);
    const profiles = await this.accounts.profiles([...new Set(members.map(({ subject }) => subject))]);
    const emails = new Map(profiles.map(({ subject, email }) => [subject, email]));
    const recipients = members.flatMap((member) => {
      const email = emails.get(member.subject);
      return email ? [{ ...member, email }] : [];
    });
    if (!recipients.length) return [];
    const deliveries = await this.devices.due(waits, recipients, platforms, NotificationDevices.DUE_BATCH);
    const locales = await this.accounts.locales([...new Set(deliveries.map(({ subject }) => subject))]);
    return deliveries.map((delivery) => ({ ...delivery, locale: locales.get(delivery.subject) }));
  }

  token(delivery: NotificationDelivery): string {
    return this.requireVault().open(delivery.subject, 'notification:' + delivery.device, delivery.sealed);
  }

  async complete(delivery: NotificationDelivery, result: PushResult): Promise<void> {
    if (result === 'unregistered') return this.devices.removeDevice(delivery.device, delivery.session);
    if (!(await this.hosts.exists(delivery.host))) return;
    const attempts = delivery.attempts + 1;
    const finished = result !== 'retry' || attempts >= NotificationDevices.DELIVERY_ATTEMPTS;
    await this.devices.recordDelivery(delivery, attempts, finished, attempts * NotificationDevices.RETRY_SECONDS);
  }

  private requireVault(): TeamVault {
    const vault = this.vault.current;
    if (!vault) throw new Error('Notification token storage is unavailable.');
    return vault;
  }
}
