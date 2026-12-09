import { Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import { ConnectionScope } from './connection-scope';
import { RemoteAccessStore, type RemoteConnection } from './remote-access.store';

describe('ConnectionScope', () => {
  const paired = (origin: string): RemoteConnection => ({
    mode: 'paired',
    origin,
    session: { expiresAt: Date.now() + 60_000, token: 't'.repeat(43) },
  });
  const scope = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
    const access = TestBed.inject(RemoteAccessStore);
    const left = vi.fn();
    const watch = (): void => runInInjectionContext(TestBed.inject(Injector), () => ConnectionScope.onLeave(left));
    return { access, left, watch };
  };

  it('stays quiet while a connection begins and tells when it ends', () => {
    const { access, left, watch } = scope();
    watch();
    access.activate(paired('https://one.example.com'));
    TestBed.tick();
    expect(left).not.toHaveBeenCalled();
    access.terminate();
    TestBed.tick();
    expect(left).toHaveBeenCalledTimes(1);
  });

  it('tells when another connection replaces the one it started with', () => {
    const { access, left, watch } = scope();
    access.activate(paired('https://one.example.com'));
    watch();
    TestBed.tick();
    expect(left).not.toHaveBeenCalled();
    access.activate(paired('https://two.example.com'));
    TestBed.tick();
    expect(left).toHaveBeenCalledTimes(1);
  });
});
