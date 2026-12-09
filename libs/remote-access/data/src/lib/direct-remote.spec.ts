import { TestBed } from '@angular/core/testing';
import { CloudNativeError, CloudPlatform } from '@pi-kit/remote-platform';
import { DirectRemote } from './direct-remote';

describe('DirectRemote', () => {
  const address = new URL('https://studio.tailnet.ts.net/');
  const remote = (openRemote: () => Promise<void>) => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useValue: { openRemote } }] });
    return TestBed.inject(DirectRemote);
  };

  beforeEach(() => localStorage.clear());

  it('reports the sentence of the code the app rejected the address with', async () => {
    const direct = remote(() => Promise.reject(new CloudNativeError('direct.address-invalid')));
    await expect(direct.open(address)).rejects.toMatchObject({
      detail: { key: 'cloud.access.nativeErrors.direct.addressInvalid' },
    });
    expect(direct.savedOrigin()).toBe('');
  });

  it('reports that the computer could not be opened when the app gives no known code', async () => {
    const direct = remote(() => Promise.reject(new CloudNativeError('unknown')));
    await expect(direct.open(address)).rejects.toMatchObject({ detail: { key: 'cloud.access.direct.failed' } });
  });

  it('remembers the computer once the app opened it', async () => {
    const direct = remote(() => Promise.resolve());
    await direct.open(address);
    expect(direct.savedOrigin()).toBe('https://studio.tailnet.ts.net');
  });
});
