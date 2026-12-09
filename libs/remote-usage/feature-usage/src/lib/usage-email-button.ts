import { Component, input, linkedSignal, resource, signal } from '@angular/core';
import { PkNotice } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import type { UsageQuery } from '@pi-kit/remote-protocol';
import { CloudTextPipe } from '@pi-kit/remote-ui';
import type { CloudUsageApi } from '@pi-kit/remote-usage/data';

@Component({
  selector: 'pk-usage-email-button',
  imports: [CloudTextPipe, PkNotice, TranslocoPipe],
  template: `
    @if (available.hasValue() && available.value()) {
      <button class="btn btn-sm btn-outline" type="button" [disabled]="disabled() || sending()" (click)="send()">
        {{ (sending() ? 'cloud.common.sending' : 'cloud.usage.email.send') | transloco }}
      </button>
    }
    @if (status(); as notice) {
      <div [attr.role]="notice.tone === 'info' ? 'status' : null">
        <pk-notice [tone]="notice.tone" [text]="notice.message | cloudText" />
      </div>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
  `,
})
export class UsageEmailButton {
  readonly api = input.required<CloudUsageApi>();
  readonly filters = input<UsageQuery>();
  readonly disabled = input(false);

  protected readonly available = resource({
    params: () => this.api(),
    loader: ({ params, abortSignal }) => params.emailAvailable(abortSignal),
  });
  protected readonly sending = signal(false);
  protected readonly status = linkedSignal({
    source: () => ({ api: this.api(), filters: this.filters() }),
    computation: (): { tone: 'info' | 'error'; message: CloudMessage } | undefined => undefined,
  });

  protected async send(): Promise<void> {
    const filters = this.filters();
    if (!filters || this.disabled() || this.sending()) return;
    const api = this.api();
    this.status.set(undefined);
    this.sending.set(true);
    try {
      await api.sendEmail(filters);
      if (this.api() === api && this.filters() === filters)
        this.status.set({ tone: 'info', message: { key: 'cloud.usage.email.sent' } });
    } catch (error) {
      if (this.api() === api && this.filters() === filters)
        this.status.set({ tone: 'error', message: CloudProblem.of(error, 'cloud.usage.problems.email') });
    } finally {
      this.sending.set(false);
    }
  }
}
