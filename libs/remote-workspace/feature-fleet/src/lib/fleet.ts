import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import {
  PkEmptyState,
  PkIcon,
  PkRemoveTrigger,
  PkScrollArea,
  PkSegmented,
  type PkSegmentOption,
} from '@pi-kit/design-system';
import type { RemoteCloud, RemoteFleetHost } from '@pi-kit/remote-protocol';
import {
  ComputerReadinessStore,
  ComputerSetup,
  WorkspaceView,
  type ComputerExtension,
  type WorkspaceLocation,
} from '@pi-kit/remote-workspace/data';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudDialog, HostPolicy } from '@pi-kit/remote-ui';

@Component({
  selector: 'pk-fleet',
  imports: [CloudDialog, TranslocoPipe, PkEmptyState, PkIcon, PkRemoveTrigger, PkScrollArea, PkSegmented],
  templateUrl: './fleet.html',
  styleUrl: './fleet.css',
})
export class Fleet {
  readonly account = input.required<RemoteCloud>();
  readonly opened = output<WorkspaceLocation>();
  readonly removeRequested = output<RemoteFleetHost>();
  readonly addRequested = output<string>();
  readonly setupRequested = output<{ team: string; host: string; only?: ComputerExtension }>();

  protected readonly policyLabel = HostPolicy.label;
  protected readonly view = inject(WorkspaceView);
  protected readonly team = this.view.fleetTeam;
  protected readonly query = this.view.fleetQuery;
  protected readonly status = this.view.fleetStatus;
  protected readonly filtersOpen = signal(false);
  protected readonly activeRemote = signal<RemoteFleetHost | null>(null);
  private readonly language = inject(Language);
  private readonly readiness = inject(ComputerReadinessStore);
  protected readonly connections = computed<readonly PkSegmentOption[]>(() => [
    { value: 'all', label: this.language.t('cloud.common.all') },
    { value: 'online', label: this.language.t('cloud.common.online') },
    { value: 'offline', label: this.language.t('cloud.common.offline') },
  ]);
  protected readonly teamNames = computed(() => new Map(this.account().teams.map(({ id, name }) => [id, name])));
  protected readonly ownedTeams = computed(
    () =>
      new Set(
        this.account()
          .teams.filter(({ role }) => role === 'owner')
          .map(({ id }) => id),
      ),
  );
  protected readonly teamScope = computed(() => (this.teamNames().has(this.team()) ? this.team() : ''));
  protected readonly activeFilters = computed(() => Number(!!this.teamScope()) + Number(this.status() !== 'all'));
  protected readonly visible = computed(() => {
    const term = this.query().trim().toLowerCase();
    const team = this.teamScope();
    const names = this.teamNames();
    return this.account().remotes.filter((remote) => {
      if (team && team !== remote.teamId) return false;
      return (
        !term || remote.name.toLowerCase().includes(term) || names.get(remote.teamId)?.toLowerCase().includes(term)
      );
    });
  });
  protected readonly online = computed(() => this.visible().filter(({ connected }) => connected).length);
  protected readonly waiting = computed(() =>
    this.visible().flatMap((remote) => remote.waiting.map((thread) => ({ remote, thread }))),
  );
  protected readonly filtered = computed(() =>
    this.visible().filter(({ connected }) => this.status() === 'all' || connected === (this.status() === 'online')),
  );

  protected readonly addTeam = computed(() => {
    const owned = this.ownedTeams();
    const scope = this.teamScope();
    return owned.has(scope) ? scope : (this.account().teams.find(({ id }) => owned.has(id))?.id ?? '');
  });
  protected readonly unfinished = computed(() => {
    const owned = this.ownedTeams();
    const models = this.readiness.models();
    return new Set(
      this.account()
        .remotes.filter((remote) => owned.has(remote.teamId) && ComputerSetup.needsFinish(remote, models[remote.id]))
        .map(({ id }) => id),
    );
  });

  constructor() {
    effect(() => {
      const owned = this.ownedTeams();
      for (const remote of this.account().remotes) {
        if (owned.has(remote.teamId) && this.configurable(remote)) void this.readiness.check(remote.id);
      }
    });
  }

  protected configurable(remote: RemoteFleetHost): boolean {
    return remote.connected && remote.canControl !== false && !!remote.workspace?.canConfigure;
  }

  protected setUp(remote: RemoteFleetHost, only?: ComputerExtension): void {
    this.activeRemote.set(null);
    this.setupRequested.emit({ team: remote.teamId, host: remote.id, ...(only ? { only } : {}) });
  }

  protected open(remote: RemoteFleetHost, thread?: string): void {
    this.opened.emit({ team: remote.teamId, host: remote.id, thread });
  }

  protected reset(): void {
    this.query.set('');
    this.team.set('');
    this.view.setFleetStatus('all');
  }
}
