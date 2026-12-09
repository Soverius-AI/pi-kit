import { Injectable, inject } from '@angular/core';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { CloudNativeError, CloudPlatform } from '@pi-kit/remote-platform';

@Injectable({ providedIn: 'root' })
export class UsageFileHandover {
  private readonly platform = inject(CloudPlatform);

  async give(file: File): Promise<void> {
    if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] }).catch((error: unknown) => {
        if (!(error instanceof DOMException) || error.name !== 'AbortError') throw error;
      });
      return;
    }
    if (this.platform.name === 'android') {
      await this.platform.saveFile(file).catch((error: unknown) => {
        throw new CloudProblem({ key: CloudNativeError.key(error, 'cloud.usage.problems.export') });
      });
      return;
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
