import { effect, inject, Injectable, type Injector, signal, untracked } from '@angular/core';
import { Language } from '@pi-kit/i18n';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { CloudHttp } from '@pi-kit/remote-cloud-http';
import {
  RemoteNotificationTargetSchema,
  parseCloudOrigin,
  type RemoteCloud,
  type RemoteNotificationTarget,
  type RemoteOverview,
  type RemoteThread,
} from '@pi-kit/remote-protocol';

const channelId = 'session-attention';
const settingKey = 'pi-kit.session-notifications';
const seenKey = 'pi-kit.session-notifications.seen';

type RemoteConnection = { mode: 'browser' | 'paired' | 'mobile'; origin: string };
type NotificationNavigation = {
  connection(): RemoteConnection | null;
  cloud(): RemoteCloud | null;
  overview(): RemoteOverview | null;
  stale(): boolean;
  blocked(): boolean;
  openTeam(team: string, host: string, thread: string): Promise<boolean>;
  openPersonal(thread: string): void;
  unavailable(): void;
};
type NotificationMode = 'off' | 'connecting' | 'denied' | 'local' | 'push';
type Observation = { origin: string; team?: string; host: string; waiting: RemoteThread[] };
type Seen = { attention: string; id: number };

@Injectable({ providedIn: 'root' })
export class MobileNotifications {
  private readonly language = inject(Language);
  private readonly device = inject(CloudPlatform);
  private readonly target = signal<RemoteNotificationTarget | null>(null);
  private readonly preference = signal(localStorage.getItem(settingKey) === 'on');
  readonly enabled = this.preference.asReadonly();
  private readonly status = signal<NotificationMode>('off');
  readonly mode = this.status.asReadonly();
  private readonly switching = signal(false);
  readonly busy = this.switching.asReadonly();
  private readonly http = new CloudHttp('/notifications');
  private readonly platform = this.device.name === 'ios' ? 'ios' : 'android';
  private readonly seen = this.restoreSeen();
  private connection: RemoteConnection | null = null;
  private departed = false;
  private remembered: Observation[] = [];
  private nextRefresh = 0;
  private generation = 0;
  private registration?: Promise<void>;
  private registerToken?: (token: string) => void;

  connect(injector: Injector, navigation: NotificationNavigation): void {
    effect(() => this.update(navigation.connection(), navigation.cloud(), navigation.overview(), navigation.stale()), {
      injector,
    });
    effect(
      () => {
        const connection = navigation.connection();
        const cloud = navigation.cloud();
        const target = this.target();
        if (!connection || !target || target.origin !== connection.origin || navigation.blocked()) return;
        untracked(() => this.openTarget(target, connection, cloud, navigation));
      },
      { injector },
    );
    void this.start((target) => this.target.set(target)).catch(() => undefined);
  }

  private openTarget(
    target: RemoteNotificationTarget,
    connection: RemoteConnection,
    cloud: RemoteCloud | null,
    navigation: NotificationNavigation,
  ): void {
    const { team, host, thread } = target;
    if (connection.mode === 'mobile' && team && cloud) {
      this.target.set(null);
      if (cloud.teams.some(({ id, role }) => id === team && role !== 'viewer')) {
        void this.device
          .closeWorkbench()
          .catch(() => undefined)
          .then(() => {
            if (navigation.connection() === connection) void navigation.openTeam(team, host, thread);
          });
      } else navigation.unavailable();
    } else if (connection.mode === 'paired' && !team && host === 'personal') {
      this.target.set(null);
      void this.device
        .closeWorkbench()
        .catch(() => undefined)
        .then(() => {
          if (navigation.connection() === connection) navigation.openPersonal(thread);
        });
    }
  }

  private async start(open: (target: RemoteNotificationTarget) => void): Promise<void> {
    let lastAction: { id: string; at: number } | undefined;
    const action = (id: string | number | undefined, data: unknown) => {
      if (lastAction && String(id) === lastAction.id && Date.now() - lastAction.at < 2000) return;
      const result = RemoteNotificationTargetSchema.safeParse(data);
      if (!result.success || parseCloudOrigin(result.data.origin) !== result.data.origin) return;
      lastAction = id === undefined ? undefined : { id: String(id), at: Date.now() };
      open(result.data);
    };
    await Promise.all([
      this.device.watchNotificationTaps(action),
      this.device.watchPushRegistration({
        registered: (value) => {
          if (this.registerToken) this.registerToken(value);
          else if (this.mode() === 'push') this.refreshPush(value);
        },
        failed: () => this.registerToken?.(''),
      }),
    ]);
    if (this.platform === 'ios') {
      void this.device
        .takeLaunchNotification()
        .then(({ id, data }) => action(id, data))
        .catch(() => undefined);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.refreshPermission();
    });
    this.refreshPermission();
  }

  private update(
    connection: RemoteConnection | null,
    cloud: RemoteCloud | null,
    overview: RemoteOverview | null,
    stale: boolean,
  ) {
    if (connection !== this.connection) {
      this.connection = connection;
      this.departed = false;
      this.nextRefresh = 0;
      this.generation++;
      if (this.enabled() && this.mode() !== 'denied')
        this.status.set(connection?.mode === 'mobile' ? 'connecting' : 'local');
    }
    if (this.departed) return;
    const observations: Observation[] = [];
    if (connection?.mode === 'paired' && overview?.state === 'online') {
      observations.push({
        origin: connection.origin,
        host: 'personal',
        waiting: overview.canControl ? overview.threads : [],
      });
    }
    if (connection?.mode === 'mobile' && cloud && !stale) {
      const control = new Set(cloud.teams.filter(({ role }) => role !== 'viewer').map(({ id }) => id));
      for (const host of cloud.remotes) {
        if (!host.connected) continue;
        observations.push({
          origin: connection.origin,
          team: host.teamId,
          host: host.id,
          waiting: host.canControl && control.has(host.teamId) ? host.waiting : [],
        });
      }
    }
    this.remembered = observations;
    this.refreshPush();
    this.showLocal();
  }

  async setEnabled(enable: boolean): Promise<void> {
    if (this.busy()) return;
    this.switching.set(true);
    try {
      if (enable) {
        if (!(await this.device.requestNotifications())) {
          this.status.set('denied');
          return;
        }
        localStorage.setItem(settingKey, 'on');
        this.preference.set(true);
        this.departed = false;
        this.nextRefresh = 0;
        this.status.set(this.connection?.mode === 'mobile' ? 'connecting' : 'local');
        await this.prepareChannel();
        this.refreshPush();
        this.showLocal();
      } else {
        localStorage.removeItem(settingKey);
        this.preference.set(false);
        this.status.set('off');
        await this.disconnect();
      }
    } catch {
      this.status.set(this.enabled() ? 'local' : 'denied');
    } finally {
      this.switching.set(false);
    }
  }

  resume(): void {
    if (!this.departed) return;
    this.departed = false;
    this.nextRefresh = 0;
    this.refreshPush();
  }

  async disconnect(): Promise<void> {
    this.departed = true;
    this.target.set(null);
    this.generation++;
    this.nextRefresh = Number.POSITIVE_INFINITY;
    this.registerToken?.('');
    this.remembered = [];
    const tasks: Promise<unknown>[] = [this.clearLocal()];
    if (this.connection?.mode === 'mobile') {
      await this.registration;
      tasks.push(this.http.response('', { method: 'DELETE', timeout: 3000 }));
      tasks.push(this.device.removeDeliveredPushNotifications());
      if (await this.supportsPush()) tasks.push(this.device.unregisterPush());
    }
    await Promise.allSettled(tasks);
  }

  private refreshPermission(): void {
    void this.device
      .notificationsAllowed()
      .then(async (allowed) => {
        if (!this.enabled()) return;
        if (!allowed) {
          this.status.set('denied');
          return;
        }
        await this.prepareChannel();
        if (this.mode() === 'off' || this.mode() === 'denied') {
          this.nextRefresh = 0;
          this.status.set(this.connection?.mode === 'mobile' ? 'connecting' : 'local');
        }
        this.refreshPush();
        this.showLocal();
      })
      .catch(() => undefined);
  }

  private async prepareChannel(): Promise<void> {
    if (this.platform === 'android') {
      await this.device.createNotificationChannel({
        id: channelId,
        name: this.language.t('cloud.notifications.channel.name'),
        description: this.language.t('cloud.notifications.channel.description'),
        importance: 4,
      });
    }
  }

  private refreshPush(replacement?: string): void {
    if (
      this.departed ||
      this.connection?.mode !== 'mobile' ||
      !this.enabled() ||
      this.mode() === 'denied' ||
      (replacement === undefined && (Date.now() < this.nextRefresh || this.registration))
    )
      return;
    const generation = this.generation;
    // Serialize token changes so an older upload cannot replace the latest token or outlive sign-out.
    const registration = (this.registration ?? Promise.resolve())
      .then(async () => {
        if (generation !== this.generation) return;
        const token = replacement ?? (await this.requestToken(generation));
        if (generation !== this.generation) return;
        const push = !!token && (await this.updateToken(token));
        if (generation !== this.generation || !this.enabled() || this.mode() === 'denied') return;
        this.status.set(push ? 'push' : 'local');
        this.nextRefresh = Date.now() + (push ? 12 * 60 : 1) * 60_000;
      })
      .finally(() => {
        if (this.registration !== registration) return;
        this.registration = undefined;
        if (generation !== this.generation) this.refreshPush();
        this.showLocal();
      });
    this.registration = registration;
  }

  private async requestToken(generation: number): Promise<string> {
    try {
      const response = await this.http.response('', { timeout: 3500 });
      const capabilities = response.ok ? await response.json() : {};
      if (generation !== this.generation || !this.enabled()) return '';
      if (capabilities?.[this.platform] === true && (await this.supportsPush()) && generation === this.generation)
        return await this.waitForToken();
    } catch {
      return '';
    }
    return '';
  }

  private supportsPush(): Promise<boolean> {
    if (this.platform === 'ios') return Promise.resolve(true);
    return this.device.supportsPush().catch(() => false);
  }

  private waitForToken(): Promise<string> {
    return new Promise((resolve) => {
      const finish = (token: string) => {
        clearTimeout(timeout);
        this.registerToken = undefined;
        resolve(token);
      };
      const timeout = setTimeout(() => finish(''), 8000);
      this.registerToken = finish;
      void this.device.registerPush().catch(() => finish(''));
    });
  }

  private async updateToken(token: string): Promise<boolean> {
    if (this.connection?.mode !== 'mobile' || !this.enabled()) return false;
    try {
      return (await this.http.response('', { method: 'PUT', body: { platform: this.platform, token }, timeout: 5000 }))
        .ok;
    } catch {
      return false;
    }
  }

  private showLocal(): void {
    const mode = this.mode();
    if (!this.enabled() || (mode !== 'local' && mode !== 'push')) return;
    const remove: number[] = [];
    for (const { waiting, ...location } of this.remembered) {
      const prefix = JSON.stringify([location.origin, location.team ?? '', location.host]) + ':';
      const waitingKeys = new Set<string>();
      for (const thread of waiting) {
        if (thread.activity !== 'waiting') continue;
        const key = prefix + thread.id;
        const attention = thread.attentionId ?? 'waiting';
        waitingKeys.add(key);
        if (mode === 'push' && thread.attentionId) continue;
        const entry = this.seen.get(key);
        if (entry?.attention === attention) continue;
        const id = entry?.id ?? (crypto.getRandomValues(new Uint32Array(1))[0] % 2_147_483_646) + 1;
        this.seen.set(key, { attention, id });
        const extra: RemoteNotificationTarget = { type: 'pi-kit.session-attention', ...location, thread: thread.id };
        void this.device
          .showNotification({
            id,
            title: this.language.t('cloud.notifications.local.title'),
            body: this.language.t('cloud.notifications.local.body'),
            channelId,
            extra,
          })
          .catch(() => {
            if (this.seen.get(key)?.attention === attention) {
              this.seen.delete(key);
              this.saveSeen();
            }
          });
      }
      for (const [key, { id }] of this.seen) {
        if (!key.startsWith(prefix) || waitingKeys.has(key)) continue;
        this.seen.delete(key);
        remove.push(id);
      }
    }
    if (remove.length) void this.device.removeDeliveredNotifications(remove).catch(() => undefined);
    this.saveSeen();
  }

  private async clearLocal(): Promise<void> {
    const ids = [...this.seen.values()].map(({ id }) => id);
    this.seen.clear();
    this.saveSeen();
    if (ids.length) {
      await Promise.allSettled([this.device.cancelNotifications(ids), this.device.removeDeliveredNotifications(ids)]);
    }
  }

  private restoreSeen(): Map<string, Seen> {
    try {
      const rows = JSON.parse(localStorage.getItem(seenKey) ?? '[]') as [string, Seen][];
      return new Map(
        rows
          .filter(
            ([key, value]) =>
              typeof key === 'string' && typeof value?.attention === 'string' && Number.isSafeInteger(value.id),
          )
          .slice(-300),
      );
    } catch {
      return new Map();
    }
  }

  private saveSeen(): void {
    for (const key of this.seen.keys()) {
      if (this.seen.size <= 300) break;
      this.seen.delete(key);
    }
    localStorage.setItem(seenKey, JSON.stringify([...this.seen]));
  }
}
