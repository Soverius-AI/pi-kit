import { Component, OnDestroy, OnInit, computed, inject, input, linkedSignal, model, signal } from '@angular/core';
import { PkChoice, PkIcon, PkNotice, PkSegmented, type PkSegmentOption } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { isOpenAiEndpoint, type OpenAiEndpoint, providerConnectionFamily } from '@pi-kit/protocol';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { CloudConfirmation, CloudDialog, CloudText, CloudTextPipe } from '@pi-kit/remote-ui';
import {
  ComputerModelSetup,
  ComputerReadinessStore,
  type ComputerProvider,
  type LocalServerSaved,
} from '@pi-kit/remote-workspace/data';
import { addProvider, OpenAiEndpointPanel } from '@pi-kit/ui';
import { LocalModelManager } from './local-model-manager';
import { LocalModelServer } from './local-model-server';
import { ProviderSignIn } from './provider-sign-in';

type Saved = { kind: 'provider'; name: string } | ({ kind: 'server' } & LocalServerSaved);

@Component({
  selector: 'pk-computer-models',
  imports: [
    PkChoice,
    PkIcon,
    PkNotice,
    PkSegmented,
    TranslocoPipe,
    CloudConfirmation,
    CloudDialog,
    CloudTextPipe,
    LocalModelManager,
    LocalModelServer,
    OpenAiEndpointPanel,
    ProviderSignIn,
  ],
  templateUrl: './computer-models.html',
  styles: `
    :host {
      display: grid;
      gap: 1rem;
    }
    .setup-flow {
      display: grid;
      gap: 1rem;
      min-width: 0;
    }
    .summary-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem 0.75rem;
    }
    .summary-row + .summary-row {
      padding-top: 0.6rem;
      border-top: 1px solid var(--pk-hair);
    }
    .summary-copy {
      display: grid;
      gap: 0.15rem;
      min-width: 0;
      flex: 1 1 14rem;
    }
    .provider-pick {
      display: grid;
      gap: 4px;
      max-height: 18rem;
      overflow-y: auto;
    }
    .provider-pick button {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 36px;
      padding: 4px 12px;
      border: 1px solid transparent;
      border-radius: 8px;
      text-align: start;
      cursor: pointer;
    }
    .provider-pick button:hover {
      background: var(--pk-tint);
    }
    .provider-pick button[aria-pressed='true'] {
      border-color: var(--color-base-300);
      background: color-mix(in srgb, var(--color-primary) 10%, transparent);
    }
    .provider-pick small,
    .muted {
      color: var(--pk-muted);
    }
    .step-foot {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
    }
    details.more > summary {
      cursor: pointer;
      color: var(--pk-muted);
      font-weight: 500;
    }
    details.more > summary:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
      border-radius: 4px;
    }
    details.more > :not(summary) {
      margin-top: 0.6rem;
    }
    details.more > p {
      margin-bottom: 0;
      font-size: 0.85rem;
    }
  `,
})
export class ComputerModels implements OnInit, OnDestroy {
  readonly host = input.required<string>();
  readonly hostName = input.required<string>();
  readonly teamProviders = input<readonly string[]>([]);
  readonly localModelsOff = input(false);
  readonly canSetUpLocalModels = input(false);
  readonly agents = input<readonly { id: string; name: string }[]>([]);
  readonly agentId = model('');
  protected readonly agent = computed(() => this.agents().find((a) => a.id === this.agentId()));
  protected readonly pickingAgent = signal(false);

  private readonly language = inject(Language);
  private readonly readiness = inject(ComputerReadinessStore);
  protected readonly setup = ComputerModelSetup.on(this.host, (hasModel) =>
    this.readiness.record(this.host(), hasModel),
  );
  protected readonly state = signal(addProvider.startAddProvider());
  protected readonly localFlow = signal('server');
  protected readonly serverAddress = signal('');
  protected readonly saved = signal<Saved | null>(null);
  protected readonly choosingDefault = signal(false);
  protected readonly signOutTarget = signal('');
  protected readonly removeTarget = signal<ComputerProvider | null>(null);
  protected readonly isEndpoint = isOpenAiEndpoint;
  private readonly cloudText = inject(CloudText);
  protected readonly endpointError = (error: unknown): string =>
    this.cloudText.show(CloudProblem.of(error, 'cloud.workspace.problems.unconfirmed'));
  protected readonly localFlows = computed<readonly PkSegmentOption[]>(() => [
    { value: 'server', label: this.language.t('cloud.workspace.localModels.flows.server') },
    { value: 'manager', label: this.language.t('cloud.workspace.localModels.flows.manager') },
  ]);
  protected readonly choices = computed(() => {
    const method = this.state().method;
    const providers = this.setup.overview()?.providers;
    if (!providers || (method !== 'subscription' && method !== 'api_key')) return [];
    const need = method === 'subscription' ? 'oauth' : 'api_key';
    const query = this.state().query.trim().toLowerCase();
    return providers
      .filter(
        (provider) =>
          provider.methods.includes(need) &&
          (!query || provider.name.toLowerCase().includes(query) || provider.id.toLowerCase().includes(query)),
      )
      .sort((a, b) => Number(a.configured) - Number(b.configured) || a.name.localeCompare(b.name));
  });
  protected readonly chosen = computed(() => {
    const id = this.state().provider;
    return this.setup.overview()?.providers.find((provider) => provider.id === id);
  });
  protected readonly canContinue = computed(() => addProvider.canContinue(this.state()));
  /** Whether the computer already has somewhere to get a model from: a connected provider, team keys or a saved default.
   * Only then does the summary with the default model make sense; a first-time user sees the ways to choose from instead. */
  protected readonly hasSource = computed(() => {
    const overview = this.setup.overview();
    if (!overview) return false;
    return this.teamProviders().length > 0 || this.setup.connected().length > 0 || overview.defaultModel !== null;
  });
  /** The "Advanced options" disclosure: it opens by itself when an advanced way is in use (a custom endpoint is being
   * edited, an ACP agent is picked) and otherwise follows what the person toggles. It never closes on its own. */
  protected readonly advancedOpen = linkedSignal<boolean, boolean>({
    source: () => this.state().method === 'endpoint' || !!this.agent(),
    computation: (inUse, previous) => inUse || (previous?.value ?? false),
  });

  ngOnInit(): void {
    void this.setup.read();
  }

  ngOnDestroy(): void {
    this.setup.stop();
  }

  protected region(id: string): string {
    if (providerConnectionFamily({ id }).id !== 'qwen-token-plan') return '';
    return id.endsWith('-cn')
      ? 'cloud.workspace.configuration.regions.china'
      : 'cloud.workspace.configuration.regions.international';
  }

  protected choose(method: addProvider.ProviderMethod): void {
    this.agentId.set('');
    this.reset();
    this.state.set(addProvider.choose(this.state(), method));
  }

  protected forward(): void {
    if (addProvider.canContinue(this.state())) this.state.set(addProvider.next(this.state()));
  }

  /** One step back. Back from the first step of a way clears it, so no tile stays pressed with nothing open. */
  protected back(): void {
    this.setup.problem.set(null);
    const state = addProvider.back(this.state());
    this.state.set(state.step === 'how' ? addProvider.startAddProvider() : state);
  }

  protected pick(provider: string): void {
    this.state.set(addProvider.pick(this.state(), provider));
  }

  protected search(query: string): void {
    this.state.set(addProvider.search(this.state(), query));
  }

  protected signedIn(): void {
    this.saved.set({ kind: 'provider', name: this.chosen()?.name ?? this.state().provider ?? '' });
    this.state.set(addProvider.next(this.state()));
    void this.setup.read();
  }

  protected editEndpoint(provider: string): void {
    this.choose('endpoint');
    this.pick(provider);
  }

  protected endpointSaved(endpoint: OpenAiEndpoint): void {
    this.saved.set({ kind: 'provider', name: endpoint.name });
    this.state.set(addProvider.next(this.state()));
    void this.setup.read();
  }

  protected async removeEndpoint(provider: string): Promise<void> {
    if (await this.setup.removeEndpoint(provider)) {
      this.removeTarget.set(null);
      this.saved.set(null);
      this.state.set(addProvider.startAddProvider());
    }
  }

  protected serverSaved(saved: LocalServerSaved): void {
    this.saved.set({ kind: 'server', ...saved });
    this.state.set(addProvider.next(this.state()));
    void this.setup.read();
  }

  protected useManagedServer(address: string): void {
    this.serverAddress.set(address);
    this.localFlow.set('server');
  }

  protected another(): void {
    this.reset();
    this.state.set(addProvider.startAddProvider());
  }

  protected chooseDefault(): void {
    this.reset();
    this.state.set(addProvider.startAddProvider());
    this.choosingDefault.set(true);
    void this.setup.readModels();
  }

  protected async saveDefault(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    const index = String(new FormData(event.currentTarget).get('model') ?? '');
    const model = index ? this.setup.models()[Number(index)] : undefined;
    if (model && (await this.setup.saveDefault(model))) this.choosingDefault.set(false);
  }

  protected async signOut(provider: ComputerProvider): Promise<void> {
    if (await this.setup.signOut(provider.id)) this.signOutTarget.set('');
  }

  private reset(): void {
    this.setup.clear();
    this.saved.set(null);
    this.choosingDefault.set(false);
    this.signOutTarget.set('');
    this.removeTarget.set(null);
    this.serverAddress.set('');
  }
}
