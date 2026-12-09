import { inject, Injectable } from '@angular/core';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { CloudNativeError, CloudPlatform } from '@pi-kit/remote-platform';

const storageKey = 'pi-kit.direct.origin';
const tailnetHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/;

@Injectable({ providedIn: 'root' })
export class DirectRemote {
  private readonly platform = inject(CloudPlatform);

  static address(value: string): URL | undefined {
    try {
      const url = new URL(value.trim());
      if (
        url.protocol !== 'https:' ||
        !tailnetHost.test(url.hostname) ||
        url.username ||
        url.password ||
        url.search ||
        (url.pathname !== '/' && url.pathname !== '/phone') ||
        (url.hash && (url.pathname !== '/phone' || !/^#[A-Z2-7]{12}$/.test(url.hash)))
      ) {
        return undefined;
      }
      return url;
    } catch {
      return undefined;
    }
  }

  savedOrigin(): string {
    try {
      return DirectRemote.address(localStorage.getItem(storageKey) ?? '')?.origin ?? '';
    } catch {
      return '';
    }
  }

  forget(): void {
    try {
      localStorage.removeItem(storageKey);
    } catch {
      return;
    }
  }

  async open(address: URL): Promise<void> {
    try {
      await this.platform.openRemote(address.href);
    } catch (error) {
      throw new CloudProblem({ key: CloudNativeError.key(error, 'cloud.access.direct.failed') });
    }
    try {
      localStorage.setItem(storageKey, address.origin);
    } catch {
      return;
    }
  }
}
