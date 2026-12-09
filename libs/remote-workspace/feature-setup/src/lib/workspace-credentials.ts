import { Component, inject, input, OnChanges, OnDestroy, signal } from '@angular/core';
import { PkIcon, PkRemoveTrigger } from '@pi-kit/design-system';
import { WorkspaceRepositoryTokenInputSchema } from '@pi-kit/remote-protocol';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudConfirmation, CloudDialog, CloudNotices, CloudTextPipe } from '@pi-kit/remote-ui';
import { WorkspaceCredentialsApi } from '@pi-kit/remote-workspace/data';

type TokenEditor = { kind: 'save'; repository?: string } | { kind: 'delete'; repository: string };
type Binding = { repository: string; origin: string };

@Component({
  selector: 'pk-workspace-credentials',
  imports: [CloudConfirmation, CloudDialog, CloudTextPipe, PkIcon, PkRemoveTrigger, TranslocoPipe],
  templateUrl: './workspace-credentials.html',
  styles: `
    .tokens-header,
    .token-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.8rem 1rem;
      flex-wrap: wrap;
    }
    .tokens-header h2,
    .token-actions {
      display: flex;
      align-items: center;
      gap: 0.45rem;
    }
    .tokens-header h2 {
      font-weight: 650;
    }
    .token-row {
      border-top: 1px solid var(--pk-hair);
      overflow-wrap: anywhere;
    }
    .token-repo {
      display: grid;
      gap: 0.2rem;
    }
    .token-repo small {
      color: var(--pk-muted);
    }
  `,
})
export class WorkspaceCredentials implements OnChanges, OnDestroy {
  readonly teamId = input.required<string>();
  private readonly notices = inject(CloudNotices);
  protected readonly rows = signal<Binding[] | null>(null);
  protected readonly editor = signal<TokenEditor | null>(null);
  protected readonly saving = signal(false);
  protected readonly loadError = signal<CloudMessage | null>(null);
  protected readonly problem = signal<CloudMessage | null>(null);
  private scope = new AbortController();

  ngOnChanges(): void {
    this.scope.abort();
    this.scope = new AbortController();
    this.rows.set(null);
    this.editor.set(null);
    this.saving.set(false);
    this.loadError.set(null);
    void this.load(new WorkspaceCredentialsApi(this.teamId()), this.scope.signal);
  }

  ngOnDestroy(): void {
    this.scope.abort();
  }

  protected open(editor: TokenEditor): void {
    this.problem.set(null);
    this.editor.set(editor);
  }

  protected close(): void {
    if (!this.saving()) this.editor.set(null);
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    if (this.saving() || !(event.target instanceof HTMLFormElement)) return;
    const values = new FormData(event.target);
    const input = WorkspaceRepositoryTokenInputSchema.safeParse({
      repository: values.get('repository'),
      token: String(values.get('token') ?? '').trim(),
    });
    if (!input.success) {
      this.problem.set({ key: 'cloud.workspace.repositoryTokens.invalid' });
      return;
    }
    const token = event.target.elements.namedItem('token');
    if (token instanceof HTMLInputElement) token.value = '';
    await this.mutate((api, signal) => api.save(input.data, signal));
  }

  protected async delete(repository: string): Promise<void> {
    if (await this.mutate((api, signal) => api.remove(repository, signal)))
      this.notices.show({ key: 'cloud.workspace.repositoryTokens.deleted', params: { repository } });
  }

  private async mutate(action: (api: WorkspaceCredentialsApi, signal: AbortSignal) => Promise<void>): Promise<boolean> {
    if (this.saving()) return false;
    const { signal } = this.scope;
    const api = new WorkspaceCredentialsApi(this.teamId());
    this.problem.set(null);
    this.saving.set(true);
    try {
      await action(api, signal);
      if (signal.aborted) return false;
      this.editor.set(null);
      await this.load(api, signal);
      return !signal.aborted;
    } catch (error) {
      if (!signal.aborted) this.problem.set(CloudProblem.of(error, 'cloud.common.saveFailed'));
      return false;
    } finally {
      if (!signal.aborted) this.saving.set(false);
    }
  }

  private async load(api: WorkspaceCredentialsApi, signal: AbortSignal): Promise<void> {
    try {
      const entries = await api.list(signal);
      if (!signal.aborted) {
        this.rows.set(entries);
        this.loadError.set(null);
      }
    } catch (error) {
      if (!signal.aborted) this.loadError.set(CloudProblem.of(error, 'cloud.workspace.repositoryTokens.load'));
    }
  }
}
