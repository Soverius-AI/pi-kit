import { english, german } from '@pi-kit/i18n/testing';
import { CloudNativeError } from './cloud-native-error';

describe('CloudNativeError', () => {
  it('keeps the code a plugin rejected with', () => {
    const error = CloudNativeError.from({
      message: 'Unlock pi-kit before changing App lock.',
      code: 'app-lock.locked',
    });
    expect(error).toBeInstanceOf(CloudNativeError);
    expect(error.code).toBe('app-lock.locked');
    expect(error.message).toBe('app-lock.locked');
    expect(CloudNativeError.key(error, 'cloud.access.appLock.changeFailed')).toBe(
      'cloud.access.nativeErrors.appLock.locked',
    );
  });

  it('turns a code outside the list into the generic code', () => {
    for (const rejection of [
      { message: 'Plugin is not implemented on android', code: 'UNIMPLEMENTED' },
      { message: 'No code at all' },
      { message: 'Not a string', code: 7 },
      { message: 'Inherited name', code: 'toString' },
    ]) {
      const error = CloudNativeError.from(rejection);
      expect(error.code).toBe('unknown');
      expect(CloudNativeError.key(error, 'cloud.access.appLock.changeFailed')).toBe(
        'cloud.access.appLock.changeFailed',
      );
    }
  });

  it('turns an error that did not come from a plugin into the generic code', () => {
    for (const failure of [new TypeError('Failed to fetch'), 'offline', null, undefined]) {
      expect(CloudNativeError.from(failure).code).toBe('unknown');
      expect(CloudNativeError.key(failure, 'cloud.access.direct.failed')).toBe('cloud.access.direct.failed');
    }
  });

  it('passes an error that already carries a code through', () => {
    const error = new CloudNativeError('session.not-saved');
    expect(CloudNativeError.from(error)).toBe(error);
  });

  it('uses the generic sentence when the action has none of its own', () => {
    expect(CloudNativeError.key(new CloudNativeError('unknown'))).toBe('cloud.access.nativeErrors.unknown');
    expect(CloudNativeError.key(new Error('offline'))).toBe('cloud.access.nativeErrors.unknown');
  });

  it('has a catalog sentence for every code in both languages', () => {
    for (const key of Object.values(CloudNativeError.keys)) {
      expect(english(key)).not.toBe('');
      expect(german(key)).not.toBe('');
    }
  });
});
