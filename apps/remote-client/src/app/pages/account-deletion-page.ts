import { Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AccountDeletionIntent, RemoteAccessStore } from '@pi-kit/remote-access/data';
import { AccountDeletionGuide, type AccountDeletionVisitor } from '@pi-kit/remote-access/feature-entry';
import { CloudRoutes } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-account-deletion-page',
  host: { style: 'display: contents' },
  imports: [AccountDeletionGuide],
  template: `<pk-account-deletion-guide
    [visitor]="visitor()"
    [privacyUrl]="access.privacyUrl()"
    (proceed)="proceed()"
  />`,
})
export class AccountDeletionPage {
  private readonly router = inject(Router);
  protected readonly access = inject(RemoteAccessStore);
  protected readonly visitor = computed<AccountDeletionVisitor>(() => {
    const mode = this.access.connection()?.mode;
    return !mode ? 'signed-out' : mode === 'paired' ? 'paired' : 'signed-in';
  });

  protected proceed(): void {
    if (this.visitor() === 'signed-in') {
      void this.router.navigate(CloudRoutes.toAccount(), { queryParams: CloudRoutes.accountDeletionQuery });
      return;
    }
    AccountDeletionIntent.keep();
    void this.router.navigate(['/', CloudRoutes.signIn]);
  }
}
