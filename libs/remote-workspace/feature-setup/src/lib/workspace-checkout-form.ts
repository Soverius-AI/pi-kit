import { Component, computed, inject, input, OnDestroy, output, signal } from '@angular/core';
import { RemoteWorkspaceSelectionSchema, WorkspaceCloneRequestSchema } from '@pi-kit/remote-protocol';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { PkNotice } from '@pi-kit/design-system';
import { CloudTextPipe } from '@pi-kit/remote-ui';
import { WorkspaceCheckoutStore, WorkspaceSessionApi } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-workspace-checkout-form',
  imports: [PkNotice, TranslocoPipe, CloudTextPipe],
  templateUrl: './workspace-checkout-form.html',
  host: { style: 'display: grid; gap: 0.8rem' },
  providers: [WorkspaceCheckoutStore],
})
export class WorkspaceCheckoutForm implements OnDestroy {
  readonly host = input.required<string>();
  readonly hostName = input.required<string>();
  readonly projects = input.required<readonly string[]>();
  readonly readyProjects = input.required<readonly string[]>();
  readonly addProject = input(false);
  readonly canCreateEmpty = input(false);
  readonly source = input<'empty' | 'repository'>('empty');
  readonly embedded = input(false);
  readonly closed = output();
  readonly startSession = output<string>();
  readonly completed = output<string>();
  private readonly checkout = inject(WorkspaceCheckoutStore);
  private readonly registering = signal(false);
  readonly submitting = computed(() => this.registering() || this.checkout.starting());
  protected readonly progress = this.checkout.progress;
  protected readonly error = signal<CloudMessage | null>(null);
  protected readonly completedProject = signal('');
  readonly addedProject = signal('');
  protected readonly useSavedToken = signal(false);
  private readonly scope = new AbortController();

  ngOnDestroy(): void {
    this.scope.abort();
  }

  protected async registerProject(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (this.submitting() || !(event.currentTarget instanceof HTMLFormElement)) return;
    const form = new FormData(event.currentTarget);
    const project = String(form.get('name') ?? '').trim();
    const empty = this.canCreateEmpty() && form.get('source') === 'empty';
    const selection = RemoteWorkspaceSelectionSchema.safeParse({ project });
    if (!selection.success) {
      this.error.set({ key: 'cloud.workspace.checkout.invalidName' });
      return;
    }
    this.registering.set(true);
    this.error.set(null);
    try {
      const result = await new WorkspaceSessionApi(this.host()).addProject(
        { project, ...(empty ? { empty: true as const } : {}) },
        this.scope.signal,
      );
      if (this.scope.signal.aborted) return;
      if (empty) this.complete(result.project);
      else this.addedProject.set(result.project);
    } catch (error) {
      if (!this.scope.signal.aborted)
        this.error.set(CloudProblem.of(error, 'cloud.workspace.checkout.projectUnconfirmed'));
    } finally {
      this.registering.set(false);
    }
  }

  protected async clone(event: Event): Promise<void> {
    event.preventDefault();
    if (this.submitting() || this.progress()?.state === 'cloning' || !(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const values = new FormData(form);
    const key = String(values.get('token') ?? '').trim();
    const result = WorkspaceCloneRequestSchema.safeParse({
      project: values.get('project'),
      repository: values.get('repository'),
      operationId: crypto.randomUUID(),
      token: key || undefined,
      useSavedToken: values.has('saved-token') ? true : undefined,
    });
    if (!result.success) {
      this.error.set({ key: 'cloud.workspace.checkout.invalid' });
      return;
    }
    const tokenInput = form.elements.namedItem('token');
    if (tokenInput instanceof HTMLInputElement) tokenInput.value = '';

    this.error.set(null);
    try {
      const project = await this.checkout.clone(this.host(), result.data);
      if (project) this.complete(project);
    } catch (error) {
      this.error.set(CloudProblem.of(error, 'cloud.workspace.checkout.unconfirmed'));
    }
  }

  protected selectSavedToken(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.useSavedToken.set(event.target.checked);
  }

  private complete(project: string): void {
    this.completedProject.set(project);
    this.completed.emit(project);
  }
}
