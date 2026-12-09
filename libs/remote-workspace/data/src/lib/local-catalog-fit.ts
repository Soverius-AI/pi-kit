type Estimate = { fitsMemory: boolean; fitsDisk: boolean };

export type LocalCatalogFitLabel = { key: string; tone: 'success' | 'warning' | 'error' };

export class LocalCatalogFit {
  static readonly gib = 1024 ** 3;

  static label(estimate: Estimate): LocalCatalogFitLabel {
    if (!estimate.fitsDisk) return { key: 'cloud.workspace.localModels.fit.disk', tone: 'error' };
    if (!estimate.fitsMemory) return { key: 'cloud.workspace.localModels.fit.memory', tone: 'warning' };
    return { key: 'cloud.workspace.localModels.fit.ok', tone: 'success' };
  }

  static canDownload(estimate: Estimate): boolean {
    return estimate.fitsDisk;
  }

  static size(bytes: number): number {
    return Math.round((bytes / LocalCatalogFit.gib) * 10) / 10;
  }
}
