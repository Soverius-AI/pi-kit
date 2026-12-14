import { TestBed } from '@angular/core/testing';
import { CloudNativeError, CloudPlatform } from '@pi-kit/remote-platform';
import { ManagedWorkbench } from './managed-workbench';

describe('ManagedWorkbench', () => {
  const origin = 'https://cloud.example.com';
  const host = '33333333-3333-4333-8333-333333333333';
  const opened: string[][] = [];
  const workbench = (openWorkbench: () => Promise<void>) => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: CloudPlatform,
          useValue: {
            openWorkbench: (url: string, token: string) => {
              opened.push([url, token]);
              return openWorkbench();
            },
          },
        },
      ],
    });
    return TestBed.inject(ManagedWorkbench);
  };

  beforeEach(() => {
    opened.length = 0;
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ token: 't'.repeat(43) })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reports the sentence of the code the app rejected the workbench with', async () => {
    const managed = workbench(() => Promise.reject(new CloudNativeError('workbench.already-open')));
    await expect(managed.open(origin, host, 'thread-1')).rejects.toMatchObject({
      detail: { key: 'cloud.access.nativeErrors.workbench.alreadyOpen' },
    });
  });

  it('reports that the workbench could not be opened when the app gives no known code', async () => {
    const managed = workbench(() => Promise.reject(new CloudNativeError('unknown')));
    await expect(managed.open(origin, host, 'thread-1')).rejects.toMatchObject({
      detail: { key: 'cloud.workspace.workbench.failed' },
    });
  });

  it('opens the session with the ticket the Cloud issued', async () => {
    await workbench(() => Promise.resolve()).open(origin, host, 'thread-1');
    expect(opened).toEqual([[`${origin}/workbench/${host}?thread=thread-1&lang=en`, 't'.repeat(43)]]);
  });
});
