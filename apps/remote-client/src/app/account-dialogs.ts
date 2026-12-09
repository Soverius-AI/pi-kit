import { Injectable, signal } from '@angular/core';

export type AccountDialog = 'create' | 'join' | 'cloud' | 'pair';

@Injectable({ providedIn: 'root' })
export class AccountDialogs {
  private readonly current = signal<AccountDialog | null>(null);
  private readonly invitation = signal(false);
  readonly open = this.current.asReadonly();
  readonly inviteOnly = this.invitation.asReadonly();

  show(dialog: AccountDialog, inviteOnly = false): void {
    this.invitation.set(inviteOnly);
    this.current.set(dialog);
  }

  close(): void {
    this.current.set(null);
  }
}
