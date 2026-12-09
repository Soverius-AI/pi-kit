import {
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  resource,
  signal,
  untracked,
  ViewEncapsulation,
} from '@angular/core';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import type {
  RemoteTeamDetail,
  RunnerEnrollmentInput,
  RunnerGroupInput,
  RunnerPoolCredentials,
} from '@pi-kit/remote-protocol';
import {
  CloudRunnersApi,
  RunnerJobRequest,
  RunnersRefreshStore,
  type RunnerJobDraft,
} from '@pi-kit/remote-runners/data';
import { CloudConfirmation, CloudNotices, CloudTextPipe } from '@pi-kit/remote-ui';
import type { RunnerConfirmation } from './runner-confirmation';
import { RunnerDashboard } from './runner-dashboard';
import { RunnerEnrollment, type RunnerEnrollmentGrant } from './runner-enrollment';
import { RunnerGroupEditor } from './runner-group-editor';
import { RunnerJobEditor } from './runner-job-editor';

type RunnerEditor = 'group' | 'enroll' | 'job' | RunnerConfirmation;

@Component({
  providers: [RunnersRefreshStore],
  selector: 'pk-runner-settings',
  imports: [
    CloudConfirmation,
    CloudTextPipe,
    PkIcon,
    PkNotice,
    RunnerDashboard,
    RunnerEnrollment,
    RunnerGroupEditor,
    RunnerJobEditor,
    TranslocoPipe,
  ],
  templateUrl: './runner-settings.html',
  styleUrl: './runner-settings.css',
  encapsulation: ViewEncapsulation.None,
})
export class RunnerSettings {
  readonly team = input.required<RemoteTeamDetail>();
  readonly active = input(true);
  protected readonly confirmations = {
    revoke: {
      title: 'cloud.runners.confirm.revoke.title',
      body: 'cloud.runners.confirm.revoke.body',
      busy: 'cloud.common.revoking',
      dismiss: 'cloud.common.cancel',
      done: 'cloud.runners.machine.revoked',
    },
    cancel: {
      title: 'cloud.runners.confirm.cancel.title',
      body: 'cloud.runners.confirm.cancel.body',
      busy: 'cloud.runners.confirm.cancel.busy',
      dismiss: 'cloud.runners.confirm.cancel.keep',
      done: 'cloud.runners.job.cancelled',
    },
    publish: {
      title: 'cloud.runners.confirm.publish.title',
      body: 'cloud.runners.confirm.publish.body',
      busy: 'cloud.runners.confirm.publish.busy',
      dismiss: 'cloud.common.cancel',
      done: 'cloud.runners.job.published',
    },
  } as const;
  private readonly teamId = computed(() => this.team().id);
  private readonly api = computed(() => new CloudRunnersApi(this.teamId()));
  protected readonly owner = computed(() => this.team().role === 'owner');
  protected readonly canRun = computed(() => this.team().role !== 'viewer');
  protected readonly origin = inject(RemoteAccessStore).cloudOrigin;
  protected readonly busy = signal(false);
  protected readonly problem = signal<CloudMessage | null>(null);
  protected readonly message = signal<CloudMessage | null>(null);
  protected readonly groupId = signal('');
  protected readonly jobId = signal('');
  protected readonly editor = signal<RunnerEditor | null>(null);
  protected readonly grant = signal<RunnerEnrollmentGrant | null>(null);
  protected readonly pool = signal<RunnerPoolCredentials | null>(null);
  private readonly jobRequest = new RunnerJobRequest();
  private readonly refresh = inject(RunnersRefreshStore);
  private readonly notices = inject(CloudNotices);
  private mutation?: AbortController;

  protected readonly dashboard = resource({
    params: () => (this.active() ? this.api() : undefined),
    loader: ({ params, abortSignal }) => params.dashboard(abortSignal),
  });
  protected readonly selectedGroup = computed(() => {
    const groups = this.dashboard.hasValue() ? this.dashboard.value().groups : [];
    return groups.find(({ id }) => id === this.groupId()) ?? groups[0];
  });
  protected readonly selectedRunners = computed(() => {
    const group = this.selectedGroup();
    return this.dashboard.hasValue()
      ? this.dashboard.value().runners.filter((runner) => runner.groupId === group?.id)
      : [];
  });
  protected readonly groupJobs = computed(() => {
    const group = this.selectedGroup();
    return this.dashboard.hasValue() ? this.dashboard.value().jobs.filter((job) => job.groupId === group?.id) : [];
  });
  protected readonly selectedJob = resource({
    params: () => (this.active() && this.jobId() ? { api: this.api(), id: this.jobId() } : undefined),
    loader: ({ params, abortSignal }) => params.api.job(params.id, abortSignal),
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.mutation?.abort());
    effect(() => {
      const active = this.active();
      untracked(() => {
        this.refresh.follow(active);
        if (active) return;
        this.grant.set(null);
        this.pool.set(null);
        this.editor.set(null);
      });
    });
    effect(() => {
      if (!this.refresh.beat()) return;
      untracked(() => {
        if (!this.dashboard.isLoading()) this.dashboard.reload();
        if (this.jobId() && !this.selectedJob.isLoading()) this.selectedJob.reload();
      });
    });
  }

  protected pickGroup(group: string): void {
    this.groupId.set(group);
    this.jobId.set('');
    this.grant.set(null);
    this.pool.set(null);
    this.jobRequest.forget();
  }

  protected createGroup(group: RunnerGroupInput): void {
    void this.change(async (api, signal) => {
      const { id } = await api.group(group, signal);
      signal.throwIfAborted();
      this.pickGroup(id);
      this.editor.set(null);
    }, 'cloud.runners.group.created');
  }

  protected createGrant(group: string, enrollment: RunnerEnrollmentInput): void {
    void this.change(async (api, signal) => {
      const grant = await api.enroll(group, enrollment, signal);
      signal.throwIfAborted();
      this.grant.set({ ...grant, platform: enrollment.platform });
    }, 'cloud.runners.enroll.tokenCreated');
  }

  protected poolCredentials(group: string): void {
    void this.change(async (api, signal) => {
      const pool = await api.pool(group, signal);
      signal.throwIfAborted();
      this.pool.set(pool);
    }, 'cloud.runners.pool.issued');
  }

  protected machine(id: string, action: 'drain' | 'resume'): void {
    void this.change((api, signal) => api.control(id, action, signal), 'cloud.runners.machine.updated');
  }

  protected queueJob(draft: RunnerJobDraft): void {
    void this.change(async (api, signal) => {
      const { id } = await api.createJob(this.jobRequest.input(draft), signal);
      signal.throwIfAborted();
      this.jobRequest.forget();
      this.jobId.set(id);
      this.editor.set(null);
    }, 'cloud.runners.job.queued');
  }

  protected open(editor: RunnerEditor): void {
    this.problem.set(null);
    this.editor.set(editor);
  }

  protected close(): void {
    if (this.busy()) return;
    this.editor.set(null);
    this.grant.set(null);
    this.pool.set(null);
    this.problem.set(null);
  }

  protected async applyConfirmation({ action, id }: RunnerConfirmation): Promise<void> {
    const done = this.confirmations[action].done;
    const applied = await this.change(
      async (api, signal) => {
        if (action === 'cancel') await api.cancel(id, signal);
        else if (action === 'publish') await api.publish(id, signal);
        else await api.control(id, 'revoke', signal);
        signal.throwIfAborted();
        this.editor.set(null);
      },
      action === 'publish' ? done : null,
    );
    if (applied && action !== 'publish') this.notices.show({ key: done });
  }

  private async change(
    operation: (api: CloudRunnersApi, signal: AbortSignal) => Promise<unknown>,
    message: string | null,
  ): Promise<boolean> {
    if (this.busy()) return false;
    const scope = new AbortController();
    this.mutation = scope;
    const api = this.api();
    this.busy.set(true);
    this.problem.set(null);
    this.message.set(null);
    try {
      await operation(api, scope.signal);
      if (scope.signal.aborted || api !== this.api()) return false;
      if (message) this.message.set({ key: message });
      this.dashboard.reload();
      if (this.jobId()) this.selectedJob.reload();
      return true;
    } catch (error) {
      if (!scope.signal.aborted && api === this.api())
        this.problem.set(CloudProblem.of(error, 'cloud.runners.problems.request'));
      return false;
    } finally {
      if (!scope.signal.aborted) this.busy.set(false);
    }
  }
}
