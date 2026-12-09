import { Component, OnDestroy, OnInit, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudAccountStore, TeamStore } from '@pi-kit/remote-teams/api';
import { CloudRoutes } from '@pi-kit/remote-ui';
import type { ComputerExtension } from '@pi-kit/remote-workspace/data';
import {
  AddComputerWizard,
  type AddComputerPlace,
  type AddComputerRequest,
  type AddComputerSession,
  type AddComputerSkill,
} from './add-computer-wizard';

@Component({
  selector: 'pk-add-computer-page',
  host: { style: 'display: contents' },
  imports: [AddComputerWizard],
  template: `
    @let account = accounts.account();
    @let connection = access.connection();
    @if (request(); as request) {
      @if (account && connection) {
        <pk-add-computer-wizard
          [account]="account"
          [team]="teams.team()"
          [relayOrigin]="connection.origin"
          [request]="request"
          [initialStep]="step()"
          (closed)="close()"
          (awaitingComputer)="accounts.awaitComputer($event)"
          (refresh)="accounts.refresh()"
          (located)="locate($event)"
          (sessionStarted)="openSession($event)"
          (computerOpened)="leave(routes.toWorkspace($event))"
          (requireSkill)="requireSkill($event)"
        />
      }
    }
  `,
})
export class AddComputerPage implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  protected readonly access = inject(RemoteAccessStore);
  protected readonly accounts = inject(CloudAccountStore);
  protected readonly teams = inject(TeamStore);
  protected readonly routes = CloudRoutes;
  readonly team = input.required<string>();
  readonly computer = input<string>();
  readonly step = input<string>();
  readonly only = input<string>();
  protected readonly request = signal<AddComputerRequest | null>(null);
  private readonly returnTo = CloudRoutes.text('returnTo');

  ngOnInit(): void {
    const only = (['models', 'project', 'skills'] as const).find((extension) => extension === this.only());
    this.request.set({ team: this.team(), host: this.computer(), ...(only ? { only } : {}) });
  }

  ngOnDestroy(): void {
    this.accounts.awaitComputer(false);
  }

  protected locate({ team, host, step }: AddComputerPlace): void {
    const only: ComputerExtension | undefined = this.request()?.only;
    const target = step === 'where' || !host ? { team } : only ? { team, host, only } : { team, host, step };
    void this.router.navigate(CloudRoutes.toSetup(target), {
      replaceUrl: true,
      state: { returnTo: this.returnTo },
    });
  }

  protected close(): void {
    const team = this.team();
    const host = this.computer();
    const known = this.accounts.account()?.remotes.some(({ id, teamId }) => id === host && teamId === team);
    this.finish();
    void this.router.navigateByUrl(
      this.returnTo ||
        this.router.createUrlTree(known ? CloudRoutes.toWorkspace({ team, host }) : CloudRoutes.toFleet()),
      { replaceUrl: true },
    );
  }

  protected openSession({ team, host, receipt }: AddComputerSession): void {
    this.leave(CloudRoutes.toWorkspace({ team, host, thread: receipt.thread }), { title: receipt.title });
  }

  protected requireSkill({ team, install }: AddComputerSkill): void {
    this.leave(CloudRoutes.toSettings(team, 'policy'), { requiredSkill: install });
  }

  protected leave(commands: string[], state: Record<string, unknown> = {}): void {
    this.finish();
    void this.router.navigate(commands, { replaceUrl: true, state });
  }

  private finish(): void {
    this.accounts.awaitComputer(false);
    void this.accounts.refresh();
  }
}
