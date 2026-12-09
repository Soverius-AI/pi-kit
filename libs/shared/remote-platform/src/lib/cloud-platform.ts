export type CloudAppLock = { enabled: boolean; available: boolean; method: string };

export type CloudNotificationChannel = { id: string; name: string; description: string; importance: 1 | 2 | 3 | 4 | 5 };

export type CloudLocalNotification = { id: number; title: string; body: string; channelId: string; extra: unknown };

export type CloudLaunchNotification = { id?: string; data?: unknown };

export type CloudNotificationTap = (id: string | number | undefined, data: unknown) => void;

export type CloudPushRegistration = { registered(token: string): void; failed(): void };

export type CloudNativeTexts = {
  appLockTitle: string;
  appLockUnlock: string;
  appLockPrompt: string;
  appLockEnable: string;
  appLockDisable: string;
  appLockTryAgain: string;
  workbenchClose: string;
  workbenchLoading: string;
  workbenchErrorTitle: string;
  workbenchErrorMessage: string;
  workbenchErrorCertificate: string;
  workbenchBack: string;
};

export abstract class CloudPlatform {
  abstract readonly native: boolean;
  abstract readonly name: 'web' | 'ios' | 'android';

  abstract signIn(url: string): Promise<string | undefined>;
  abstract loadSession(): Promise<string | undefined>;
  abstract saveSession(value: string): Promise<void>;
  abstract clearSession(): Promise<void>;

  abstract openRemote(url: string): Promise<void>;
  abstract openWorkbench(url: string, token: string): Promise<void>;
  abstract closeWorkbench(): Promise<void>;

  abstract appLock(): Promise<CloudAppLock>;
  abstract setAppLock(enabled: boolean): Promise<CloudAppLock>;

  abstract setNativeTexts(texts: CloudNativeTexts): Promise<void>;

  abstract saveFile(file: File): Promise<boolean>;

  abstract watchNotificationTaps(tap: CloudNotificationTap): Promise<void>;
  abstract takeLaunchNotification(): Promise<CloudLaunchNotification>;
  abstract notificationsAllowed(): Promise<boolean>;
  abstract requestNotifications(): Promise<boolean>;
  abstract createNotificationChannel(channel: CloudNotificationChannel): Promise<void>;
  abstract showNotification(notification: CloudLocalNotification): Promise<void>;
  abstract cancelNotifications(ids: number[]): Promise<void>;
  abstract removeDeliveredNotifications(ids: number[]): Promise<void>;

  abstract supportsPush(): Promise<boolean>;
  abstract watchPushRegistration(registration: CloudPushRegistration): Promise<void>;
  abstract registerPush(): Promise<void>;
  abstract unregisterPush(): Promise<void>;
  abstract removeDeliveredPushNotifications(): Promise<void>;
}
