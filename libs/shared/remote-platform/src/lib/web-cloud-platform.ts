import { Injectable } from '@angular/core';
import { CloudNativeError } from './cloud-native-error';
import { CloudPlatform, type CloudAppLock, type CloudLaunchNotification } from './cloud-platform';

@Injectable()
export class WebCloudPlatform extends CloudPlatform {
  readonly native = false;
  readonly name = 'web';

  signIn(url: string): Promise<string | undefined> {
    window.location.assign(url);
    return Promise.resolve(undefined);
  }

  loadSession(): Promise<string | undefined> {
    return this.unavailable();
  }

  saveSession(): Promise<void> {
    return this.unavailable();
  }

  clearSession(): Promise<void> {
    return this.unavailable();
  }

  openRemote(): Promise<void> {
    return this.unavailable();
  }

  openWorkbench(): Promise<void> {
    return this.unavailable();
  }

  closeWorkbench(): Promise<void> {
    return this.unavailable();
  }

  appLock(): Promise<CloudAppLock> {
    return this.unavailable();
  }

  setAppLock(): Promise<CloudAppLock> {
    return this.unavailable();
  }

  setNativeTexts(): Promise<void> {
    return Promise.resolve();
  }

  saveFile(): Promise<boolean> {
    return this.unavailable();
  }

  watchNotificationTaps(): Promise<void> {
    return this.unavailable();
  }

  takeLaunchNotification(): Promise<CloudLaunchNotification> {
    return this.unavailable();
  }

  notificationsAllowed(): Promise<boolean> {
    return this.unavailable();
  }

  requestNotifications(): Promise<boolean> {
    return this.unavailable();
  }

  createNotificationChannel(): Promise<void> {
    return this.unavailable();
  }

  showNotification(): Promise<void> {
    return this.unavailable();
  }

  cancelNotifications(): Promise<void> {
    return this.unavailable();
  }

  removeDeliveredNotifications(): Promise<void> {
    return this.unavailable();
  }

  supportsPush(): Promise<boolean> {
    return this.unavailable();
  }

  watchPushRegistration(): Promise<void> {
    return this.unavailable();
  }

  registerPush(): Promise<void> {
    return this.unavailable();
  }

  unregisterPush(): Promise<void> {
    return this.unavailable();
  }

  removeDeliveredPushNotifications(): Promise<void> {
    return this.unavailable();
  }

  private unavailable(): Promise<never> {
    return Promise.reject(new CloudNativeError('unknown'));
  }
}
