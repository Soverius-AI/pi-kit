import { ConflictException } from '@nestjs/common';
import type { MobileDeviceDriver, MobileDeviceInput } from '@pi-kit/protocol';

export const PERSON_IS_DRIVING = 'A person is operating the device. Try again when they have let go.';

export class DeviceControl {
  waitMs = 1500;
  lingerMs = 1500;
  private touching = false;
  private agentActions = 0;
  private lingering: NodeJS.Timeout | undefined;
  private current: MobileDeviceDriver = null;
  private readonly listeners = new Set<(driver: MobileDeviceDriver) => void>();
  private readonly lifted = new Set<() => void>();

  get driver(): MobileDeviceDriver {
    return this.current;
  }

  onChange(listener: (driver: MobileDeviceDriver) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  admit(events: MobileDeviceInput[]): MobileDeviceInput[] {
    if (this.agentActions > 0 || this.lingering) return [];
    for (const event of events) {
      if (event.kind !== 'touch') continue;
      this.touching = event.phase === 'start' || event.phase === 'move';
    }
    if (!this.touching) for (const resume of [...this.lifted]) resume();
    this.publish();
    return events;
  }

  letGo(): void {
    this.touching = false;
    for (const resume of [...this.lifted]) resume();
    this.publish();
  }

  async act<Result>(action: () => Promise<Result>): Promise<Result> {
    if (this.touching) await this.untilLifted();
    if (this.touching) throw new ConflictException(PERSON_IS_DRIVING);
    clearTimeout(this.lingering);
    this.lingering = undefined;
    this.agentActions += 1;
    this.publish();
    try {
      return await action();
    } finally {
      this.agentActions -= 1;
      if (this.agentActions === 0) {
        this.lingering = setTimeout(() => {
          this.lingering = undefined;
          this.publish();
        }, this.lingerMs);
        this.lingering.unref();
      }
      this.publish();
    }
  }

  dispose(): void {
    clearTimeout(this.lingering);
    this.lingering = undefined;
    this.listeners.clear();
    for (const resume of [...this.lifted]) resume();
  }

  private untilLifted(): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.lifted.delete(done);
        resolve();
      };
      const timer = setTimeout(done, this.waitMs);
      this.lifted.add(done);
    });
  }

  private publish(): void {
    const next: MobileDeviceDriver =
      this.agentActions > 0 || this.lingering ? 'agent' : this.touching ? 'person' : null;
    if (next === this.current) return;
    this.current = next;
    for (const listener of this.listeners) listener(next);
  }
}
