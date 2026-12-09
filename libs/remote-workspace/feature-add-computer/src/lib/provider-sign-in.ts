import { Component, OnDestroy, OnInit, effect, input, output } from '@angular/core';
import { PkNotice } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudTextPipe } from '@pi-kit/remote-ui';
import { ProviderLogin } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-provider-sign-in',
  imports: [PkNotice, TranslocoPipe, CloudTextPipe],
  host: { class: 'pk-wizard-box' },
  template: `
    @let login = flow;
    <div class="flex items-center gap-2">
      <strong>{{ 'cloud.workspace.setup.models.signInTo' | transloco: { provider: providerName() } }}</strong>
      @if (!login.result()) {
        <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
      }
    </div>
    @if (login.problem()) {
      <pk-notice tone="error" [text]="login.problem() | cloudText" />
    }
    @if (login.result() === 'done') {
      <p role="status">{{ 'cloud.workspace.setup.models.signedIn' | transloco }}</p>
    } @else if (login.result() !== 'error') {
      @if (login.authUrl(); as url) {
        <p>{{ login.instructions() || ('cloud.workspace.configuration.login.browser' | transloco) }}</p>
        <div>
          <a class="btn btn-sm btn-primary" [href]="url" target="_blank" rel="noopener noreferrer">{{
            'cloud.workspace.configuration.login.open' | transloco
          }}</a>
        </div>
      }
      @if (login.device(); as device) {
        <p>
          {{ 'cloud.workspace.configuration.login.enter' | transloco }}
          <strong
            ><code>{{ device.code }}</code></strong
          >
          {{ 'cloud.workspace.configuration.login.onThe' | transloco }}
          <a class="link" [href]="device.url" target="_blank" rel="noopener noreferrer">{{
            'cloud.workspace.configuration.login.activationPage' | transloco
          }}</a
          >.
        </p>
      }
      @if (login.prompt(); as pending) {
        <form class="dialog-fields" (submit)="answer($event, pending.promptId)">
          <div class="field-group">
            <label for="provider-sign-in-answer">{{ pending.message }}</label>
            @if (pending.kind === 'select') {
              <select id="provider-sign-in-answer" class="select" name="value" required>
                @for (option of pending.options ?? []; track option.id) {
                  <option [value]="option.id">{{ option.label }}</option>
                }
              </select>
            } @else {
              <input
                id="provider-sign-in-answer"
                class="input"
                name="value"
                [type]="pending.kind === 'secret' ? 'password' : 'text'"
                autocomplete="off"
                spellcheck="false"
                [placeholder]="pending.placeholder ?? ''"
                required
              />
            }
          </div>
          <div>
            <button type="submit" class="btn btn-sm btn-primary" [disabled]="login.busy()">
              {{ 'cloud.common.continue' | transloco }}
            </button>
          </div>
        </form>
      } @else {
        <p role="status">
          {{ login.progress() || ('cloud.workspace.configuration.login.waiting' | transloco) }}
        </p>
      }
    }
    @if (login.result() !== 'done') {
      <div>
        <button type="button" class="btn btn-sm btn-ghost" (click)="cancelled.emit()">
          {{ (login.result() ? 'cloud.common.back' : 'cloud.workspace.configuration.login.cancel') | transloco }}
        </button>
      </div>
    }
  `,
})
export class ProviderSignIn implements OnInit, OnDestroy {
  readonly host = input.required<string>();
  readonly provider = input.required<string>();
  readonly providerName = input.required<string>();
  readonly type = input.required<'oauth' | 'api_key'>();
  readonly done = output();
  readonly cancelled = output();
  protected readonly flow = ProviderLogin.on(this.host);

  constructor() {
    effect(() => {
      if (this.flow.result() === 'done') this.done.emit();
    });
  }

  ngOnInit(): void {
    void this.flow.start(this.provider(), this.type());
  }

  ngOnDestroy(): void {
    this.flow.cancel();
  }

  protected answer(event: SubmitEvent, promptId: string): void {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    const field = event.currentTarget.elements.namedItem('value');
    if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) return;
    const value = field.value;
    field.value = '';
    void this.flow.answer(promptId, value);
  }
}
