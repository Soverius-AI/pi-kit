export type CloudNativeErrorCode =
  | 'app-lock.setting-missing'
  | 'app-lock.unavailable'
  | 'app-lock.locked'
  | 'app-lock.biometrics-missing'
  | 'app-lock.not-saved'
  | 'app-lock.not-verified'
  | 'sign-in.address-invalid'
  | 'sign-in.already-open'
  | 'sign-in.not-opened'
  | 'sign-in.not-finished'
  | 'session.unavailable'
  | 'session.not-read'
  | 'session.corrupt'
  | 'session.invalid'
  | 'session.not-saved'
  | 'session.not-removed'
  | 'workbench.address-invalid'
  | 'workbench.unavailable'
  | 'workbench.already-open'
  | 'direct.address-invalid'
  | 'file.invalid'
  | 'file.not-saved'
  | 'unknown';

export class CloudNativeError extends Error {
  static readonly keys: Readonly<Record<CloudNativeErrorCode, string>> = {
    'app-lock.setting-missing': 'cloud.access.nativeErrors.appLock.settingMissing',
    'app-lock.unavailable': 'cloud.access.nativeErrors.appLock.unavailable',
    'app-lock.locked': 'cloud.access.nativeErrors.appLock.locked',
    'app-lock.biometrics-missing': 'cloud.access.nativeErrors.appLock.biometricsMissing',
    'app-lock.not-saved': 'cloud.access.nativeErrors.appLock.notSaved',
    'app-lock.not-verified': 'cloud.access.nativeErrors.appLock.notVerified',
    'sign-in.address-invalid': 'cloud.access.nativeErrors.signIn.addressInvalid',
    'sign-in.already-open': 'cloud.access.nativeErrors.signIn.alreadyOpen',
    'sign-in.not-opened': 'cloud.access.nativeErrors.signIn.notOpened',
    'sign-in.not-finished': 'cloud.access.nativeErrors.signIn.notFinished',
    'session.unavailable': 'cloud.access.nativeErrors.session.unavailable',
    'session.not-read': 'cloud.access.nativeErrors.session.notRead',
    'session.corrupt': 'cloud.access.nativeErrors.session.corrupt',
    'session.invalid': 'cloud.access.nativeErrors.session.invalid',
    'session.not-saved': 'cloud.access.nativeErrors.session.notSaved',
    'session.not-removed': 'cloud.access.nativeErrors.session.notRemoved',
    'workbench.address-invalid': 'cloud.access.nativeErrors.workbench.addressInvalid',
    'workbench.unavailable': 'cloud.access.nativeErrors.workbench.unavailable',
    'workbench.already-open': 'cloud.access.nativeErrors.workbench.alreadyOpen',
    'direct.address-invalid': 'cloud.access.nativeErrors.direct.addressInvalid',
    'file.invalid': 'cloud.access.nativeErrors.file.invalid',
    'file.not-saved': 'cloud.access.nativeErrors.file.notSaved',
    unknown: 'cloud.access.nativeErrors.unknown',
  };

  constructor(readonly code: CloudNativeErrorCode) {
    super(code);
    this.name = 'CloudNativeError';
  }

  static from(error: unknown): CloudNativeError {
    if (error instanceof CloudNativeError) return error;
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    return new CloudNativeError(CloudNativeError.known(code) ? code : 'unknown');
  }

  static key(error: unknown, fallback = CloudNativeError.keys.unknown): string {
    return error instanceof CloudNativeError && error.code !== 'unknown' ? CloudNativeError.keys[error.code] : fallback;
  }

  private static known(code: unknown): code is CloudNativeErrorCode {
    return typeof code === 'string' && Object.hasOwn(CloudNativeError.keys, code);
  }
}
