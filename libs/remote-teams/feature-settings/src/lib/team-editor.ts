import { inject, signal } from '@angular/core';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { TeamStore } from '@pi-kit/remote-teams/data';

export class TeamEditor<T> {
  private readonly store = inject(TeamStore);
  private readonly open = signal<T | null>(null);
  private readonly failure = signal<CloudMessage | null>(null);
  readonly current = this.open.asReadonly();
  readonly problem = this.failure.asReadonly();
  readonly busy = this.store.busy;

  static fields(event: SubmitEvent): FormData | null {
    event.preventDefault();
    return event.currentTarget instanceof HTMLFormElement ? new FormData(event.currentTarget) : null;
  }

  static text(fields: FormData, name: string): string {
    return String(fields.get(name) ?? '').trim();
  }

  show(editor: T): void {
    this.failure.set(null);
    this.open.set(editor);
  }

  close(): void {
    if (!this.store.busy()) this.open.set(null);
  }

  refuse(key: string): void {
    this.failure.set({ key });
  }

  async save(change: () => Promise<void>): Promise<boolean> {
    if (this.store.busy()) return false;
    this.failure.set(null);
    try {
      await change();
    } catch (error) {
      this.failure.set(CloudProblem.of(error, 'cloud.teams.problems.change'));
      return false;
    }
    this.open.set(null);
    return true;
  }
}
