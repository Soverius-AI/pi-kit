import { Component, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { AccountSettings } from '@pi-kit/remote-access/feature-entry';
import { CloudRoutes } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-account-page',
  host: { style: 'display: contents' },
  imports: [AccountSettings],
  template: `<pk-account-settings [confirming]="delete() === 'confirm'" (confirmingChange)="confirm($event)" />`,
})
export class AccountPage {
  private readonly router = inject(Router);
  readonly delete = input<string>();

  protected confirm(open: boolean): void {
    void this.router.navigate(CloudRoutes.toAccount(), {
      queryParams: open ? CloudRoutes.accountDeletionQuery : {},
      replaceUrl: true,
    });
  }
}
