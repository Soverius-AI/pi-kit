import {
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  ViewEncapsulation,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { PkNotice, PkWizard, PkWizardFrame, type PkWizardStep } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import type {
  RemoteCloud,
  RemoteSkillInstall,
  RemoteTeamDetail,
  RemoteWorkspaceReceipt,
} from '@pi-kit/remote-protocol';
import { CloudTextPipe } from '@pi-kit/remote-ui';
import {
  ComputerEnrollment,
  ComputerEnrollmentStore,
  ComputerReadinessStore,
  ComputerSetup,
  type ComputerExtension,
  type ComputerMode,
  type ComputerSetupStep,
  type PendingEnrollment,
} from '@pi-kit/remote-workspace/data';
import { NewWorkspaceSessionForm } from '@pi-kit/remote-workspace/feature-thread';
import { ComputerConnect } from './computer-connect';
import { ComputerLocation } from './computer-location';
import { ComputerModels } from './computer-models';
import { ComputerProject } from './computer-project';
import { ComputerSkills } from './computer-skills';

export type AddComputerRequest = { team: string; host?: string; only?: ComputerExtension };
export type AddComputerSession = { team: string; host: string; receipt: RemoteWorkspaceReceipt };
export type AddComputerSkill = { team: string; install: RemoteSkillInstall };
export type AddComputerPlace = { team: string; host: string; step: ComputerSetupStep | 'skills' };

@Component({
  selector: 'pk-add-computer-wizard',
  imports: [
    PkNotice,
    PkWizard,
    PkWizardFrame,
    TranslocoPipe,
    CloudTextPipe,
    ComputerConnect,
    ComputerLocation,
    ComputerModels,
    ComputerProject,
    ComputerSkills,
    NewWorkspaceSessionForm,
  ],
  encapsulation: ViewEncapsulation.None,
  templateUrl: './add-computer-wizard.html',
  styleUrl: './add-computer-wizard.css',
  host: { style: 'display: contents' },
})
export class AddComputerWizard implements OnInit, OnDestroy {
  readonly account = input.required<RemoteCloud>();
  readonly team = input<RemoteTeamDetail | null>(null);
  readonly relayOrigin = input.required<string>();
  readonly request = input.required<AddComputerRequest>();
  readonly initialStep = input<string>();
  readonly closed = output();
  readonly awaitingComputer = output<boolean>();
  readonly refresh = output();
  readonly sessionStarted = output<AddComputerSession>();
  readonly computerOpened = output<{ team: string; host: string }>();
  readonly requireSkill = output<AddComputerSkill>();
  readonly located = output<AddComputerPlace>();

  /** The rail names the five steps and nothing more: the card of each step carries its own explanation. */
  private static readonly titles: Record<ComputerSetupStep, string> = {
    where: 'cloud.workspace.setup.steps.where.title',
    connect: 'cloud.workspace.setup.steps.connect.title',
    models: 'cloud.workspace.setup.steps.models.title',
    project: 'cloud.workspace.setup.steps.project.title',
    start: 'cloud.workspace.setup.steps.start.title',
  };
  private static readonly names: Record<ComputerMode, string> = {
    desktop: 'cloud.workspace.setup.modes.desktop.name',
    headless: 'cloud.workspace.setup.modes.headless.name',
    docker: 'cloud.workspace.setup.modes.docker.name',
    connector: 'cloud.workspace.setup.modes.connector.name',
    'docker-manual': 'cloud.workspace.setup.modes.dockerManual.name',
  };

  private readonly language = inject(Language);
  protected readonly enrollment = inject(ComputerEnrollmentStore);
  private readonly readiness = inject(ComputerReadinessStore);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private opener?: HTMLElement;

  protected readonly step = signal<ComputerSetupStep | 'skills' | null>(null);
  protected readonly teamId = signal('');
  protected readonly mode = signal<ComputerMode>('desktop');
  protected readonly problem = signal<CloudMessage | null>(null);
  protected readonly notice = signal<CloudMessage | null>(null);
  protected readonly advancing = signal(false);
  private readonly target = signal('');
  private readonly customName = signal<string | null>(null);

  protected readonly single = computed(() => this.request().only);
  protected readonly ownedTeams = computed(() => this.account().teams.filter(({ role }) => role === 'owner'));
  protected readonly teamName = computed(() => this.account().teams.find(({ id }) => id === this.teamId())?.name ?? '');
  private readonly teamRemotes = computed(() =>
    this.account().remotes.filter(({ teamId }) => teamId === this.teamId()),
  );
  protected readonly name = computed(
    () =>
      this.customName() ??
      ComputerSetup.suggestName(
        this.language.t(AddComputerWizard.names[this.mode()]),
        this.teamRemotes().map(({ name }) => name),
      ),
  );
  protected readonly pending = computed(() => (this.target() ? null : this.enrollment.pending()));
  protected readonly hostId = computed(() => {
    const pending = this.pending();
    return pending ? ComputerEnrollment.host(pending, this.teamRemotes()) : this.target();
  });
  protected readonly remote = computed(() => this.teamRemotes().find(({ id }) => id === this.hostId()));
  protected readonly hostName = computed(() => this.remote()?.name ?? this.pending()?.name ?? '');
  protected readonly connected = computed(() => !!this.remote()?.connected);
  protected readonly manual = computed(() => {
    const pending = this.pending();
    return !!pending && !ComputerSetup.usesSetupCode(pending.mode);
  });
  protected readonly configurable = computed(() => {
    const remote = this.remote();
    return !!remote?.connected && remote.canControl !== false && !!remote.workspace?.canConfigure;
  });
  protected readonly agentId = signal('');
  protected readonly hasModel = computed(
    () =>
      this.remote()?.workspace?.acpAgents?.some((a) => a.id === this.agentId()) ||
      this.readiness.models()[this.hostId()],
  );
  private readonly state = computed(() => ComputerSetup.state(this.remote(), this.hasModel()));
  protected readonly selectedProject = signal('');
  protected readonly hasProject = computed(() => this.state().hasProject);
  private readonly teamDetail = computed(() => {
    const team = this.team();
    return team?.id === this.teamId() ? team : null;
  });
  protected readonly teamProviders = computed(() => this.teamDetail()?.providers ?? []);
  protected readonly localModelsOff = computed(() => !!this.teamDetail()?.hostPolicy.localModelsDisabled);
  protected readonly localSkills = computed(() => {
    const team = this.teamDetail();
    if (!team) return [];
    const installs = new Set(team.skillInstalls.map(({ name }) => name));
    return team.requiredSkills.filter((name) => !installs.has(name));
  });
  protected readonly title = computed(() =>
    this.language.t(
      this.single() === 'models'
        ? 'cloud.workspace.setup.extend.addProvider'
        : this.single() === 'project'
          ? 'cloud.workspace.setup.extend.addProject'
          : this.single() === 'skills'
            ? 'cloud.workspace.setup.extend.addSkills'
            : this.target()
              ? 'cloud.workspace.setup.finish'
              : 'cloud.workspace.setup.title',
    ),
  );
  protected readonly rail = computed<readonly PkWizardStep[]>(() => {
    const step = this.step();
    if (this.single() || !step || step === 'skills') return [];
    return ComputerSetup.progress(this.state(), step, !!this.pending()).map(({ id, state, reachable }) => ({
      id,
      state,
      reachable,
      title: this.language.t(AddComputerWizard.titles[id]),
    }));
  });
  /** "Step 2 of 5 · Connect": what a narrow window shows instead of the rail. */
  protected readonly progressLabel = computed(() => {
    const rail = this.rail();
    const now = rail.findIndex(({ state }) => state === 'now');
    if (now < 0) return '';
    return this.language.t('cloud.workspace.setup.progress', {
      step: now + 1,
      total: rail.length,
      title: rail[now].title,
    });
  });

  constructor() {
    afterRenderEffect(() => {
      this.step();
      const dialog = this.dialog().nativeElement;
      if (!dialog.open) {
        const active = dialog.ownerDocument.activeElement;
        this.opener = active instanceof HTMLElement ? active : undefined;
        dialog.showModal();
      }
      dialog.querySelector<HTMLElement>('.pk-wizard-frame > h1')?.focus({ preventScroll: true });
    });
    effect(() => this.awaitingComputer.emit(this.step() === 'connect' && !this.connected()));
    effect(() => {
      const step = this.step();
      if (step) this.located.emit({ team: this.teamId(), host: this.hostId(), step });
    });
  }

  ngOnInit(): void {
    const request = this.request();
    const stored = this.enrollment.pending() ?? this.recover(request);
    const hosts = stored ? ComputerEnrollment.hosts(stored) : [];
    const own = !!stored && stored.team === request.team && (!request.host || hosts.includes(request.host));
    const waiting = own && !!stored && ComputerEnrollment.waiting(stored, this.account().remotes);
    this.teamId.set(request.team);
    if (stored && waiting) {
      this.mode.set(stored.mode);
      this.customName.set(stored.name);
      this.step.set('connect');
    } else if (request.host) {
      if (own) this.enrollment.dismiss();
      this.target.set(own && stored ? ComputerEnrollment.host(stored, this.teamRemotes()) : request.host);
      if (request.only) this.step.set(request.only);
      else void this.resume(ComputerSetup.steps.find((step) => step === this.initialStep()));
    } else {
      if (stored) this.enrollment.dismiss();
      this.step.set('where');
    }
  }

  ngOnDestroy(): void {
    this.dialog().nativeElement.close();
    const opener = this.opener;
    queueMicrotask(() => {
      if (opener?.isConnected && !opener.ownerDocument.querySelector('dialog:modal'))
        opener.focus({ preventScroll: true });
    });
  }

  protected cancel(event: Event): void {
    event.preventDefault();
    this.close();
  }

  protected close(): void {
    if (this.connected()) this.finishEnrollment();
    this.closed.emit();
  }

  protected go(step: string): void {
    const known = ComputerSetup.steps.find((id) => id === step);
    if (!known) return;
    this.problem.set(null);
    this.step.set(known);
  }

  protected rename(name: string): void {
    this.customName.set(name);
  }

  protected pickTeam(team: string): void {
    this.teamId.set(team);
  }

  protected async enroll(): Promise<void> {
    const name = this.name().trim();
    if (!name || this.enrollment.busy()) return;
    this.agentId.set('');
    this.selectedProject.set('');
    this.target.set('');
    if (!(await this.attempt(() => this.enrollment.start(this.teamId(), name, this.mode())))) return;
    this.customName.set(name);
    this.step.set('connect');
  }

  protected async renew(): Promise<void> {
    await this.attempt(() => this.enrollment.renew());
  }

  protected async addAnother(): Promise<void> {
    if (this.enrollment.busy()) return;
    const name = ComputerSetup.nextName(
      this.hostName() || this.name(),
      this.teamRemotes().map((remote) => remote.name),
    );
    this.enrollment.dismiss();
    this.agentId.set('');
    this.selectedProject.set('');
    this.target.set('');
    this.customName.set(name);
    const enrolled = await this.attempt(() => this.enrollment.start(this.teamId(), name, this.mode()));
    this.step.set(enrolled ? 'connect' : 'where');
  }

  protected async afterConnect(): Promise<void> {
    if (this.advancing()) return;
    this.advancing.set(true);
    try {
      if (this.configurable()) await this.readiness.check(this.hostId(), true);
      if (this.step() === 'connect') this.step.set('models');
    } finally {
      this.advancing.set(false);
    }
  }

  protected started(receipt: RemoteWorkspaceReceipt): void {
    const address = { team: this.teamId(), host: this.hostId() };
    this.finishEnrollment();
    this.sessionStarted.emit({ ...address, receipt });
  }

  protected openComputer(): void {
    const address = { team: this.teamId(), host: this.hostId() };
    this.finishEnrollment();
    this.computerOpened.emit(address);
  }

  protected require(install: RemoteSkillInstall): void {
    this.requireSkill.emit({ team: this.teamId(), install });
  }

  private finishEnrollment(): void {
    if (!this.pending()) return;
    // Keep the address stable. Clearing the host here would navigate back to Add a computer as the session opens.
    this.target.set(this.hostId());
    this.enrollment.dismiss();
  }

  /** Resume only the owner's setup for the computer in this tab's address. */
  private recover(request: AddComputerRequest): PendingEnrollment | null {
    if (!request.host || request.only || !this.ownedTeams().some(({ id }) => id === request.team)) return null;
    return this.enrollment.resume(request.team, request.host);
  }

  private async resume(requested?: ComputerSetupStep): Promise<void> {
    if (this.configurable()) await this.readiness.check(this.hostId(), true);
    const step = ComputerSetup.resume(this.state(), !!this.remote(), requested);
    if (step === 'where') {
      this.agentId.set('');
      this.selectedProject.set('');
      this.target.set('');
      this.notice.set({ key: 'cloud.workspace.setup.where.codeGone' });
    }
    this.step.set(step);
  }

  private async attempt(action: () => Promise<void>): Promise<boolean> {
    this.problem.set(null);
    this.notice.set(null);
    try {
      await action();
      return !!this.enrollment.pending();
    } catch (error) {
      this.problem.set(CloudProblem.of(error, ComputerEnrollment.failed));
      return false;
    }
  }
}
