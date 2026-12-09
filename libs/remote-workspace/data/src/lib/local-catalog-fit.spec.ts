import { english } from '@pi-kit/i18n/testing';
import { LocalCatalogFit } from './local-catalog-fit';

describe('LocalCatalogFit', () => {
  it('labels a file by what the computer lacks, disk before memory', () => {
    expect(LocalCatalogFit.label({ fitsMemory: true, fitsDisk: true })).toEqual({
      key: 'cloud.workspace.localModels.fit.ok',
      tone: 'success',
    });
    expect(LocalCatalogFit.label({ fitsMemory: false, fitsDisk: true })).toEqual({
      key: 'cloud.workspace.localModels.fit.memory',
      tone: 'warning',
    });
    expect(LocalCatalogFit.label({ fitsMemory: false, fitsDisk: false }).key).toBe(
      'cloud.workspace.localModels.fit.disk',
    );
    expect(LocalCatalogFit.label({ fitsMemory: true, fitsDisk: false }).tone).toBe('error');
  });

  it('uses the wording of the desktop model manager', () => {
    expect(english('cloud.workspace.localModels.fit.ok')).toBe(english('settings.modelManagement.fitsEstimatedBudget'));
    expect(english('cloud.workspace.localModels.fit.memory')).toBe(
      english('settings.modelManagement.exceedsRAMBudget'),
    );
    expect(english('cloud.workspace.localModels.fit.disk')).toBe(english('settings.modelManagement.notEnoughDisk'));
  });

  it('allows a download that exceeds the memory estimate and blocks one that does not fit the disk', () => {
    expect(LocalCatalogFit.canDownload({ fitsMemory: false, fitsDisk: true })).toBe(true);
    expect(LocalCatalogFit.canDownload({ fitsMemory: true, fitsDisk: false })).toBe(false);
  });

  it('shows sizes in GiB with one decimal', () => {
    expect(LocalCatalogFit.size(8.94 * 1024 ** 3)).toBe(8.9);
    expect(LocalCatalogFit.size(0)).toBe(0);
  });
});
