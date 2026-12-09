import { Injectable } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { PushNotifications } from '@capacitor/push-notifications';
import {
  CloudNativeError,
  CloudPlatform,
  type CloudAppLock,
  type CloudLaunchNotification,
  type CloudLocalNotification,
  type CloudNativeTexts,
  type CloudNotificationChannel,
  type CloudNotificationTap,
  type CloudPushRegistration,
} from '@pi-kit/remote-platform';

interface MobileCloudBridge {
  signIn(options: { url: string }): Promise<{ callback: string } | undefined>;
  load(): Promise<{ value: string } | undefined>;
  save(options: { value: string }): Promise<void>;
  clear(): Promise<void>;
  supportsPush(): Promise<{ supported: boolean }>;
  takeLaunchNotification(): Promise<CloudLaunchNotification>;
  setNativeTexts(texts: CloudNativeTexts): Promise<void>;
  saveFile(options: { name: string; type: string; data: string }): Promise<{ saved: boolean }>;
}

interface DirectRemoteBridge {
  open(options: { url: string }): Promise<void>;
  closeWorkbench(): Promise<void>;
  openCloud(options: { url: string; token: string }): Promise<void>;
}

interface AppLockBridge {
  state(): Promise<CloudAppLock>;
  setEnabled(options: { enabled: boolean }): Promise<CloudAppLock>;
}

@Injectable()
export class CapacitorCloudPlatform extends CloudPlatform {
  private readonly mobileCloud = registerPlugin<MobileCloudBridge>('MobileCloud');
  private readonly directRemote = registerPlugin<DirectRemoteBridge>('DirectRemote');
  private readonly appLockBridge = registerPlugin<AppLockBridge>('AppLock');
  readonly native = Capacitor.isNativePlatform();
  readonly name = Capacitor.getPlatform() === 'ios' ? 'ios' : 'android';

  async signIn(url: string): Promise<string | undefined> {
    return (await this.plugin(this.mobileCloud.signIn({ url })))?.callback;
  }

  async loadSession(): Promise<string | undefined> {
    return (await this.plugin(this.mobileCloud.load()))?.value;
  }

  saveSession(value: string): Promise<void> {
    return this.plugin(this.mobileCloud.save({ value }));
  }

  clearSession(): Promise<void> {
    return this.plugin(this.mobileCloud.clear());
  }

  openRemote(url: string): Promise<void> {
    return this.plugin(this.directRemote.open({ url }));
  }

  openWorkbench(url: string, token: string): Promise<void> {
    return this.plugin(this.directRemote.openCloud({ url, token }));
  }

  closeWorkbench(): Promise<void> {
    return this.plugin(this.directRemote.closeWorkbench());
  }

  appLock(): Promise<CloudAppLock> {
    return this.plugin(this.appLockBridge.state());
  }

  setAppLock(enabled: boolean): Promise<CloudAppLock> {
    return this.plugin(this.appLockBridge.setEnabled({ enabled }));
  }

  setNativeTexts(texts: CloudNativeTexts): Promise<void> {
    return this.plugin(this.mobileCloud.setNativeTexts(texts));
  }

  async saveFile(file: File): Promise<boolean> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let start = 0; start < bytes.length; start += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
    return (await this.plugin(this.mobileCloud.saveFile({ name: file.name, type: file.type, data: btoa(binary) })))
      .saved;
  }

  async watchNotificationTaps(tap: CloudNotificationTap): Promise<void> {
    await this.plugin(
      Promise.all([
        LocalNotifications.addListener('localNotificationActionPerformed', ({ actionId, notification }) => {
          if (actionId === 'tap') tap(notification.id, notification.extra);
        }),
        PushNotifications.addListener('pushNotificationActionPerformed', ({ actionId, notification }) => {
          if (actionId === 'tap') tap(notification.id, notification.data);
        }),
      ]),
    );
  }

  takeLaunchNotification(): Promise<CloudLaunchNotification> {
    return this.plugin(this.mobileCloud.takeLaunchNotification());
  }

  async notificationsAllowed(): Promise<boolean> {
    return (await this.plugin(LocalNotifications.checkPermissions())).display === 'granted';
  }

  async requestNotifications(): Promise<boolean> {
    return (await this.plugin(LocalNotifications.requestPermissions())).display === 'granted';
  }

  createNotificationChannel(channel: CloudNotificationChannel): Promise<void> {
    return this.plugin(LocalNotifications.createChannel(channel));
  }

  async showNotification(notification: CloudLocalNotification): Promise<void> {
    await this.plugin(
      LocalNotifications.schedule({ notifications: [{ ...notification, isExactNotification: false }] }),
    );
  }

  cancelNotifications(ids: number[]): Promise<void> {
    return this.plugin(LocalNotifications.cancel({ notifications: ids.map((id) => ({ id })) }));
  }

  removeDeliveredNotifications(ids: number[]): Promise<void> {
    return this.plugin(LocalNotifications.removeDeliveredNotificationsById({ ids }));
  }

  async supportsPush(): Promise<boolean> {
    return (await this.plugin(this.mobileCloud.supportsPush())).supported;
  }

  async watchPushRegistration(registration: CloudPushRegistration): Promise<void> {
    await this.plugin(
      Promise.all([
        PushNotifications.addListener('registration', ({ value }) => registration.registered(value)),
        PushNotifications.addListener('registrationError', () => registration.failed()),
      ]),
    );
  }

  registerPush(): Promise<void> {
    return this.plugin(PushNotifications.register());
  }

  unregisterPush(): Promise<void> {
    return this.plugin(PushNotifications.unregister());
  }

  removeDeliveredPushNotifications(): Promise<void> {
    return this.plugin(PushNotifications.removeAllDeliveredNotifications());
  }

  private async plugin<T>(call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      throw CloudNativeError.from(error);
    }
  }
}
