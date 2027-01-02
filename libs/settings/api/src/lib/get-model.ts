import { Language } from '@pi-kit/i18n';
import { TranslocoPipe } from '@pi-kit/i18n';
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import type { LocalServer } from '@pi-kit/protocol';
import { localServerLine, serverLabel } from '@pi-kit/ui';
import { ProviderCardsStore } from '@pi-kit/settings/data';
import { LoginFlow } from './login-flow';
import { LocalRuntimeWizard } from './local-runtime-wizard';
import { PkIcon } from '@pi-kit/design-system';

/** The way of getting a model whose controls are open. An API key has no inline controls: it opens the key workflow. */
export type GetModelMethod = 'account' | 'local';

/**
 * The ways to get a model, on the onboarding's "Connect a model" screen. One of them leads: a local server this machine already runs ("Use Ollama", one
 * click, nothing to type) or, with none found, signing in to a provider account. The other ways are a quiet list underneath: sign in, an API key, a local model.
 * Choosing a way reveals its controls in place: the sign-in picker (every provider pi can sign in to, none singled out) with `pk-login-flow`; the local server
 * address with "Test connection" and the runtime wizard. The API key opens the workflow dialog, never a field here. It uses the same sign-in and API-key flows
 * as Settings › Providers, so a credential is added the same way everywhere, and lists what is already connected above the ways.
 */
@Component({
  selector: 'pk-get-model',
  imports: [LoginFlow, LocalRuntimeWizard, NgTemplateOutlet, TranslocoPipe, PkIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ob-providers" data-testid="get-model">
      @if (connected().length > 0) {
        <ul class="ob-connected" data-testid="connected" [attr.aria-label]="'settings.getModel.connected' | transloco">
          @for (line of connected(); track line) {
            <li data-testid="card-status">
              <pk-icon name="check" size="14" /><span>{{ line }}</span>
            </li>
          }
        </ul>
      }

      @if (server(); as server) {
        <button
          type="button"
          class="ob-choice primary"
          data-testid="use-local"
          [disabled]="ob.local().phase === 'saving'"
          (click)="ob.saveLocal(server.baseUrl)"
        >
          <span class="ob-icon"><pk-icon name="monitor" size="20" /></span>
          <span>
            <strong>{{ 'settings.getModel.use' | transloco: { value1: line(server).strong } }}</strong>
            <span class="t-sm muted">{{ 'settings.getModel.found' | transloco: { value1: line(server).text } }}</span>
          </span>
          @if (ob.local().phase === 'saving') {
            <span class="loading loading-spinner loading-xs" role="status"></span>
          } @else {
            <pk-icon name="chevron-right" size="16" />
          }
        </button>
        @if (method() !== 'local' && ob.local().error; as error) {
          <p class="t-sm text-error m-0" role="alert" data-testid="local-error">{{ error }}</p>
        }
      } @else if (ob.accounts().length > 0) {
        <button
          type="button"
          class="ob-choice primary"
          data-testid="choose-account"
          aria-controls="ob-account-panel"
          [attr.aria-expanded]="method() === 'account'"
          (click)="choose('account')"
        >
          <span class="ob-icon"><pk-icon name="sign-in" size="20" /></span>
          <span>
            <strong>{{ 'settings.getModel.signInWithAnAccount' | transloco }}</strong>
            <span class="t-sm muted">{{ 'settings.getModel.accountsHint' | transloco }}</span>
          </span>
          <pk-icon [name]="method() === 'account' ? 'chevron-down' : 'chevron-right'" size="16" />
        </button>
        @if (method() === 'account') {
          <ng-container [ngTemplateOutlet]="accountPanel" />
        }
      }

      <div class="ob-ways" role="group" [attr.aria-label]="'settings.getModel.otherWays' | transloco">
        @if (server() && ob.accounts().length > 0) {
          <button
            type="button"
            class="ob-way"
            data-testid="choose-account"
            aria-controls="ob-account-panel"
            [attr.aria-expanded]="method() === 'account'"
            (click)="choose('account')"
          >
            <pk-icon name="sign-in" size="16" />
            <span>{{ 'settings.getModel.signInWithAnAccount' | transloco }}</span>
            <pk-icon [name]="method() === 'account' ? 'chevron-down' : 'chevron-right'" size="16" />
          </button>
          @if (method() === 'account') {
            <ng-container [ngTemplateOutlet]="accountPanel" />
          }
        }
        <button #keyTrigger type="button" class="ob-way" data-testid="add-key-card" (click)="ob.addKey()">
          <pk-icon name="key" size="16" />
          <span>{{ 'settings.getModel.useAnAPIKey' | transloco }}</span>
          <pk-icon name="chevron-right" size="16" />
        </button>
        <button
          type="button"
          class="ob-way"
          data-testid="local-more"
          aria-controls="ob-local-panel"
          [attr.aria-expanded]="method() === 'local'"
          (click)="choose('local')"
        >
          <pk-icon name="monitor" size="16" />
          <span>{{
            server()
              ? ('settings.getModel.anotherLocalServer' | transloco)
              : ('settings.getModel.runALocalModel' | transloco)
          }}</span>
          <pk-icon [name]="method() === 'local' ? 'chevron-down' : 'chevron-right'" size="16" />
        </button>
        @if (method() === 'local') {
          <div class="ob-method" id="ob-local-panel" data-testid="local-panel">
            @if (ob.servers().length === 0) {
              <p class="t-sm m-0">
                {{ 'settings.getModel.nothingAnsweredOn' | transloco }} <code>:8080</code>
                {{ 'settings.getModel.llamaSwapLlamaCppSRouterOr' | transloco }} <code>:11434</code>
                {{ 'settings.getModel.ollamaStartOneThenPress' | transloco }}
                <b>{{ 'settings.getModel.detectAgain' | transloco }}</b
                >{{ 'settings.getModel.llamaCppWith' | transloco }} <code>llama-server --models-dir ~/models</code
                >{{ 'settings.getModel.orOllamaWith' | transloco }} <code>ollama serve</code
                >{{ 'settings.getModel.anyServerThatSpeaksTheOpenAIAPI' | transloco }}
              </p>
            } @else {
              <p class="t-sm m-0">
                {{
                  'settings.getModel.foundOnThisMachineUseAddsAll'
                    | transloco
                      : {
                          value1:
                            ob.servers().length === 1
                              ? ('settings.getModel.oneServer' | transloco)
                              : ob.servers().length + ('settings.getModel.servers' | transloco),
                          value2: serverNames(),
                        }
                }}
              </p>
            }
            <form class="ob-actions" (submit)="$event.preventDefault(); ob.testLocal()">
              <label class="sr-only" for="local-url">{{ 'settings.getModel.serverAddress' | transloco }}</label>
              <input
                id="local-url"
                class="input input-sm mono"
                [placeholder]="'settings.getModel.http1270018080V1' | transloco"
                spellcheck="false"
                autocomplete="off"
                data-testid="local-url"
                [value]="ob.localUrl()"
                (input)="ob.setLocalUrl($any($event.target).value)"
              />
              <button
                type="submit"
                class="btn btn-sm"
                data-testid="local-test"
                [disabled]="ob.local().phase !== 'idle' || !ob.localUrl().trim()"
              >
                {{ 'settings.getModel.testConnection' | transloco }}
              </button>
              <button
                type="button"
                class="btn btn-sm btn-ghost"
                data-testid="detect-again"
                [disabled]="ob.detecting()"
                (click)="ob.detect()"
              >
                {{ 'settings.getModel.detectAgain' | transloco }}
              </button>
            </form>
            @if (ob.local().phase === 'testing') {
              <div class="t-sm flex items-center gap-2" role="status">
                <span class="loading loading-spinner loading-xs"></span>
                {{ 'settings.getModel.askingTheServer' | transloco }}
              </div>
            }
            @if (ob.local().result; as result) {
              @if (result.ok) {
                <div class="flex flex-wrap items-center gap-2" role="status" data-testid="local-result">
                  <span class="chip ok">{{ 'settings.getModel.reachable' | transloco }}</span>
                  <span class="t-sm"
                    >{{ result.models.length }}
                    {{
                      result.models.length === 1
                        ? ('settings.getModel.model' | transloco)
                        : ('settings.getModel.models' | transloco)
                    }}
                    @if (result.models.length > 0) {
                      : {{ result.models.slice(0, 4).join(', ') }}
                      @if (result.models.length > 4) {
                        , …
                      }
                    }
                  </span>
                  <button
                    type="button"
                    class="btn btn-sm btn-primary ml-auto"
                    data-testid="local-save"
                    [disabled]="ob.local().phase === 'saving' || result.models.length === 0"
                    (click)="ob.saveLocal(result.baseUrl, result.models)"
                  >
                    {{
                      'settings.getModel.use'
                        | transloco
                          : {
                              value1:
                                result.models.length === 1
                                  ? ('settings.getModel.thisModel' | transloco)
                                  : ('settings.getModel.these' | transloco) +
                                    result.models.length +
                                    ('settings.getModel.models46183' | transloco),
                            }
                    }}
                  </button>
                </div>
              }
            }
            @if (ob.local().error; as error) {
              <div class="t-sm text-error break-words" role="alert" data-testid="local-error">{{ error }}</div>
            }
            <pk-local-runtime-wizard />
          </div>
        }
      </div>

      <pk-login-flow />
    </div>

    <ng-template #accountPanel>
      <form
        class="ob-method"
        id="ob-account-panel"
        data-testid="account-panel"
        (submit)="$event.preventDefault(); ob.signInAccount()"
      >
        <label class="t-sm font-medium" for="ob-account">{{ 'settings.getModel.provider' | transloco }}</label>
        <div class="ob-actions">
          <select
            id="ob-account"
            class="select select-sm"
            data-testid="account-picker"
            [value]="ob.account()"
            (change)="ob.setAccount($any($event.target).value)"
          >
            @if (!ob.account()) {
              <option value="" disabled selected>{{ 'settings.getModel.chooseAProvider' | transloco }}</option>
            }
            @for (p of ob.accounts(); track p.id) {
              <option [value]="p.id" [selected]="p.id === ob.account()">
                {{ p.name }}
                @if (p.configured) {
                  ({{ 'settings.getModel.signedIn' | transloco }})
                }
              </option>
            }
          </select>
          <button type="submit" class="btn btn-sm btn-primary" data-testid="account-sign-in" [disabled]="!ob.account()">
            {{ 'settings.getModel.signIn' | transloco }}
          </button>
        </div>
      </form>
    </ng-template>
  `,
})
export class GetModel {
  protected readonly i18n = inject(Language);
  protected readonly ob = inject(ProviderCardsStore);
  /** The way whose controls are open; choosing it again closes them. */
  protected readonly method = signal<GetModelMethod | undefined>(undefined);
  /** The local server that leads: Ollama when it runs, else the first one found. */
  protected readonly server = computed<LocalServer | undefined>(() => {
    const servers = this.ob.servers();
    return servers.find((s) => s.kind === 'ollama') ?? servers[0];
  });
  /** What already has a model, one line each: sign-ins, then keys, then local servers. */
  protected readonly connected = computed(() => {
    const status = this.ob.statuses();
    return [...status.subscription, ...status.key, ...status.local];
  });

  private readonly keyTrigger = viewChild<ElementRef<HTMLButtonElement>>('keyTrigger');

  focusKeyTrigger(): void {
    this.keyTrigger()?.nativeElement.focus({ preventScroll: true });
  }

  protected choose(method: GetModelMethod): void {
    this.method.update((current) => (current === method ? undefined : method));
  }

  protected line(server: LocalServer): { strong: string; text: string } {
    return localServerLine(this.i18n.t, server);
  }

  protected serverNames(): string {
    return this.ob
      .servers()
      .map((s) => serverLabel(this.i18n.t, s))
      .join(', ');
  }
}
