import { Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class WorkbenchReopen {
  private readonly count = signal(0);
  readonly requests = this.count.asReadonly();

  request(): void {
    this.count.update((value) => value + 1);
  }
}
