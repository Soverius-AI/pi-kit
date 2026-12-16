import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type OnInit,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type { OpenAiEndpoint, SaveOpenAiEndpoint } from '@pi-kit/protocol';

export interface EndpointConnection {
  loadEndpoint(provider: string, signal: AbortSignal): Promise<OpenAiEndpoint>;
  saveEndpoint(endpoint: SaveOpenAiEndpoint, signal: AbortSignal): Promise<OpenAiEndpoint>;
}

/** Model IDs come from the user. Some Chat Completions servers have no model discovery route. */
@Component({
  selector: 'pk-openai-endpoint',
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="flex flex-col gap-3" data-testid="endpoint-panel" (submit)="$event.preventDefault(); save()">
      <fieldset class="flex flex-col gap-3" [disabled]="busy() || loadFailed()">
        <label class="flex flex-col gap-1">
          <span class="lbl">{{ 'settings.openAiEndpoint.name' | transloco }}</span>
          <input
            class="input input-sm w-full"
            data-testid="endpoint-name"
            required
            maxlength="100"
            autocomplete="off"
            [value]="name()"
            (input)="name.set($any($event.target).value)"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="lbl">{{ 'settings.openAiEndpoint.url' | transloco }}</span>
          <input
            class="input input-sm w-full mono"
            data-testid="endpoint-url"
            type="url"
            required
            maxlength="500"
            autocomplete="off"
            spellcheck="false"
            [placeholder]="'settings.openAiEndpoint.urlPlaceholder' | transloco"
            [value]="url()"
            (input)="url.set($any($event.target).value)"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="lbl">{{ 'settings.openAiEndpoint.models' | transloco }}</span>
          <textarea
            class="textarea textarea-sm w-full mono"
            data-testid="endpoint-models"
            required
            rows="2"
            spellcheck="false"
            [value]="ids()"
            (input)="ids.set($any($event.target).value)"
          ></textarea>
        </label>
        @if (hasKey()) {
          <label class="flex flex-col gap-1">
            <span class="lbl">{{ 'settings.litellm.auth' | transloco }}</span>
            <select
              class="select select-sm w-full"
              data-testid="endpoint-auth"
              [value]="auth()"
              (change)="auth.set($any($event.target).value); key.set('')"
            >
              <option value="saved" [selected]="auth() === 'saved'">
                {{ 'settings.litellm.savedKey' | transloco }}
              </option>
              <option value="key">{{ 'settings.openAiEndpoint.key' | transloco }}</option>
              <option value="none">{{ 'settings.litellm.noKey' | transloco }}</option>
            </select>
          </label>
        }
        @if (auth() === 'key') {
          <label class="flex flex-col gap-1">
            <span class="lbl">
              {{ 'settings.openAiEndpoint.key' | transloco }}
              @if (!hasKey()) {
                <span class="chip">{{ 'settings.composio.optional' | transloco }}</span>
              }
            </span>
            <input
              data-testid="endpoint-key"
              class="input input-sm w-full"
              type="password"
              [required]="hasKey()"
              autocomplete="new-password"
              spellcheck="false"
              [value]="key()"
              (input)="key.set($any($event.target).value)"
            />
          </label>
          <p class="hint m-0">{{ 'settings.openAiEndpoint.keyHint' | transloco }}</p>
        }
        @if (needsKey()) {
          <p class="hint m-0" role="status">{{ 'settings.openAiEndpoint.reenter' | transloco }}</p>
        }
        <button type="submit" class="btn btn-sm btn-primary ml-auto" data-testid="endpoint-save" [disabled]="!valid()">
          {{ 'settings.litellm.save' | transloco }}
        </button>
      </fieldset>
      @if (error()) {
        <p class="text-error t-sm m-0" role="alert">{{ error() }}</p>
      }
    </form>
  `,
})
export class OpenAiEndpointPanel implements OnInit {
  readonly provider = input<string>();
  readonly connection = input.required<EndpointConnection>();
  readonly formatError = input<(error: unknown) => string>();
  readonly saved = output<OpenAiEndpoint>();
  private readonly i18n = inject(Language);
  private readonly abort = new AbortController();
  private readonly savedUrl = signal('');
  protected readonly name = signal('');
  protected readonly url = signal('');
  protected readonly ids = signal('');
  protected readonly key = signal('');
  protected readonly hasKey = signal(false);
  protected readonly auth = signal<'saved' | 'key' | 'none'>('key');
  protected readonly busy = signal(false);
  protected readonly loadFailed = signal(false);
  protected readonly error = signal('');
  protected readonly needsKey = computed(
    () => this.auth() === 'saved' && this.savedUrl() !== this.url().trim().replace(/\/+$/, ''),
  );
  private readonly models = computed(() =>
    this.ids()
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  protected readonly valid = computed(
    () =>
      !!this.name().trim() &&
      !!this.url().trim() &&
      this.models().length > 0 &&
      !this.needsKey() &&
      (!this.hasKey() || this.auth() !== 'key' || !!this.key().trim()),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.abort.abort();
      this.key.set('');
    });
  }

  ngOnInit(): void {
    const id = this.provider();
    if (id) void this.load(id);
  }

  private async load(id: string): Promise<void> {
    this.busy.set(true);
    try {
      const connection = await this.connection().loadEndpoint(id, this.abort.signal);
      this.name.set(connection.name);
      this.url.set(connection.baseUrl);
      this.savedUrl.set(connection.baseUrl);
      this.ids.set(connection.models.join('\n'));
      this.hasKey.set(connection.hasApiKey);
      this.auth.set(connection.hasApiKey ? 'saved' : 'key');
    } catch {
      this.loadFailed.set(true);
      this.error.set(this.i18n.t('settings.openAiEndpoint.loadError'));
    } finally {
      this.busy.set(false);
    }
  }

  protected async save(): Promise<void> {
    if (this.busy() || this.loadFailed() || !this.valid()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const connection = await this.connection().saveEndpoint(
        {
          provider: this.provider(),
          name: this.name().trim(),
          baseUrl: this.url().trim(),
          models: this.models(),
          ...(this.auth() === 'saved' ? {} : { apiKey: this.auth() === 'key' ? this.key().trim() : '' }),
        },
        this.abort.signal,
      );
      this.key.set('');
      if (!this.abort.signal.aborted) this.saved.emit(connection);
    } catch (error) {
      this.error.set(this.formatError()?.(error) ?? (error instanceof Error ? error.message : String(error)));
    } finally {
      this.busy.set(false);
    }
  }
}
