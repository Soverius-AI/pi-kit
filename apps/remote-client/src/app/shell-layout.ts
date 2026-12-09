import { Injectable, signal } from '@angular/core';
import { BrowserFlag } from '@pi-kit/remote-ui';

@Injectable({ providedIn: 'root' })
export class ShellLayout {
  private readonly choice = new BrowserFlag('pi-kit.cloud.sidebar-collapsed');
  private readonly state = signal(this.choice.read());
  readonly collapsed = this.state.asReadonly();

  toggle(): void {
    const collapsed = !this.state();
    this.state.set(collapsed);
    this.choice.write(collapsed);
  }
}
