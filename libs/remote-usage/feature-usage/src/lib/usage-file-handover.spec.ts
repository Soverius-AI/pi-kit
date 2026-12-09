import { TestBed } from '@angular/core/testing';
import { CloudNativeError, CloudPlatform } from '@pi-kit/remote-platform';
import { UsageFileHandover } from './usage-file-handover';

describe('UsageFileHandover', () => {
  const file = new File(['a,b\n1,2\n'], 'team-usage.csv', { type: 'text/csv' });
  const handover = (platform: Partial<CloudPlatform>) => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useValue: platform }] });
    return TestBed.inject(UsageFileHandover);
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shares the file where the device can share files', async () => {
    const share = vi.fn(async (_data: ShareData) => undefined);
    const saveFile = vi.fn(async () => true);
    vi.stubGlobal('navigator', { canShare: () => true, share });
    await handover({ name: 'ios', saveFile }).give(file);
    expect(share).toHaveBeenCalledWith({ files: [file] });
    expect(saveFile).not.toHaveBeenCalled();
  });

  it('treats a dismissed share sheet as done', async () => {
    const share = vi.fn(async () => {
      throw new DOMException('Abort due to cancellation of share.', 'AbortError');
    });
    vi.stubGlobal('navigator', { canShare: () => true, share });
    await expect(handover({ name: 'ios' }).give(file)).resolves.toBeUndefined();
  });

  it('asks Android where to save the file, because its web view can neither share nor download', async () => {
    const saveFile = vi.fn(async (_file: File) => true);
    const link = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    vi.stubGlobal('navigator', {});
    await handover({ name: 'android', saveFile }).give(file);
    expect(saveFile).toHaveBeenCalledWith(file);
    expect(link).not.toHaveBeenCalled();
  });

  it('reports the sentence of the code Android rejected the file with', async () => {
    vi.stubGlobal('navigator', {});
    const refused = handover({
      name: 'android',
      saveFile: () => Promise.reject(new CloudNativeError('file.not-saved')),
    });
    await expect(refused.give(file)).rejects.toMatchObject({
      detail: { key: 'cloud.access.nativeErrors.file.notSaved' },
    });
    const unknown = handover({ name: 'android', saveFile: () => Promise.reject(new CloudNativeError('unknown')) });
    await expect(unknown.give(file)).rejects.toMatchObject({ detail: { key: 'cloud.usage.problems.export' } });
  });

  it('downloads through a link in a browser', async () => {
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:usage', revokeObjectURL: () => undefined });
    await handover({ name: 'web' }).give(file);
    expect(downloads).toEqual(['team-usage.csv']);
  });
});
