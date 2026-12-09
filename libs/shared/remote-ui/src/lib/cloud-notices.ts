import { Injectable, signal } from '@angular/core';
import type { CloudMessage } from '@pi-kit/remote-cloud-http';

@Injectable({ providedIn: 'root' })
export class CloudNotices {
  private readonly current = signal<CloudMessage | null>(null);
  readonly message = this.current.asReadonly();

  show(message: CloudMessage): void {
    this.current.set(message);
  }

  clear(): void {
    this.current.set(null);
  }
}
