import { Component, computed, input, OnDestroy, OnInit, output, signal } from '@angular/core';
import type { RemoteWorkspaceCheck, RemoteWorkspaceReceipt } from '@pi-kit/remote-protocol';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { PkNotice } from '@pi-kit/design-system';
import { CloudTextPipe } from '@pi-kit/remote-ui';
import { WorkspaceSessionApi } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-new-workspace-session-form',
  imports: [PkNotice, TranslocoPipe, CloudTextPipe],
  templateUrl: './new-workspace-session-form.html',
  host: { style: 'display: grid; gap: 0.8rem' },
})
export class NewWorkspaceSessionForm implements OnInit, OnDestroy {
  readonly host = input.required<string>();
  readonly hostName = input.required<string>();
  readonly projects = input.required<readonly string[]>();
  readonly initialProject = input('');
  readonly agents = input<readonly { id: string; name: string }[]>([]);
  readonly initialAgent = input('');
  protected readonly agentId = signal('');
  readonly canAddProject = input(false);
  readonly canConfigure = input(false);
  readonly embedded = input(false);
  readonly addProject = output();
  readonly configure = output();
  readonly closed = output();
  readonly created = output<RemoteWorkspaceReceipt>();
  protected readonly project = signal('');
  protected readonly check = signal<RemoteWorkspaceCheck | null>(null);
  readonly busy = signal(false);
  protected readonly error = signal<CloudMessage | null>(null);
  protected readonly ready = computed(
    () =>
      (!this.agentId() || this.agents().some((a) => a.id === this.agentId())) &&
      this.check()?.issues.length === 0 &&
      this.projects().includes(this.project()),
  );
  private readonly scope = new AbortController();
  private api?: WorkspaceSessionApi;
  private attempt?: { agentId?: string; project: string; title: string; operationId: string };

  ngOnInit(): void {
    this.api = new WorkspaceSessionApi(this.host());
    this.agentId.set(this.initialAgent());
    const initial = this.initialProject();
    this.project.set(this.projects().includes(initial) ? initial : (this.projects()[0] ?? ''));
    void this.verify();
  }

  ngOnDestroy(): void {
    this.scope.abort();
  }

  protected async selectAgent(event: Event): Promise<void> {
    if (!(event.target instanceof HTMLSelectElement)) return;
    this.agentId.set(event.target.value);
    await this.verify();
  }
  protected async select(event: Event): Promise<void> {
    if (!(event.target instanceof HTMLSelectElement)) return;
    this.project.set(event.target.value);
    await this.verify();
  }

  protected async verify(): Promise<void> {
    const api = this.api;
    if (!api || this.busy() || !this.project()) return;
    this.check.set(null);
    await this.run(async () =>
      this.check.set(await api.check(this.project(), this.scope.signal, this.agentId() || undefined)),
    );
  }

  protected async submit(event: Event): Promise<void> {
    event.preventDefault();
    const api = this.api;
    if (!api || this.busy() || !this.ready() || !(event.target instanceof HTMLFormElement)) return;
    const title = String(new FormData(event.target).get('title') ?? '').trim();
    if (!title) return;
    const project = this.project();
    const agentId = this.agentId() || undefined;
    if (this.attempt?.project !== project || this.attempt.title !== title || this.attempt.agentId !== agentId)
      this.attempt = { project, title, ...(agentId ? { agentId } : {}), operationId: crypto.randomUUID() };
    const attempt = this.attempt;
    await this.run(async () => {
      const receipt = await api.create(attempt, this.scope.signal);
      if (!this.scope.signal.aborted) this.created.emit(receipt);
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
    } catch (error) {
      if (!this.scope.signal.aborted) this.error.set(CloudProblem.of(error, 'cloud.workspace.newSession.noResponse'));
    } finally {
      this.busy.set(false);
    }
  }
}
