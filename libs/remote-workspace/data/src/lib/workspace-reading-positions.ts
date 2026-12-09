import { Injectable } from '@angular/core';
import { ConnectionScope } from '@pi-kit/remote-access/api';

type ReadingPosition = { top: number; pinned: boolean };

@Injectable({ providedIn: 'root' })
export class WorkspaceReadingPositions {
  private readonly threads = new Map<string, ReadingPosition>();

  constructor() {
    ConnectionScope.onLeave(() => this.clear());
  }

  get(key: string): ReadingPosition | undefined {
    return this.threads.get(key);
  }

  save(key: string, position: ReadingPosition): void {
    this.threads.delete(key);
    this.threads.set(key, position);
    const oldest = this.threads.keys().next().value;
    if (this.threads.size > 100 && oldest) this.threads.delete(oldest);
  }

  clear(): void {
    this.threads.clear();
  }
}
