import { Injectable, computed, signal } from '@angular/core';
import { ConnectionScope } from '@pi-kit/remote-access/api';
import { BrowserFlag, SessionChoice } from '@pi-kit/remote-ui';

@Injectable({ providedIn: 'root' })
export class WorkspaceView {
  readonly fleetTeam = signal('');
  readonly fleetQuery = signal('');
  private readonly connection = new SessionChoice('pi-kit.cloud.fleet.status', ['online', 'offline'], 'all');
  readonly fleetStatus = signal(this.connection.read());
  readonly sessionQuery = signal('');
  readonly showArchived = signal(false);
  readonly computer = signal('');
  readonly session = signal('');
  private readonly focusChoice = new BrowserFlag('pi-kit.cloud.focus');
  private readonly focusWanted = signal(this.focusChoice.read());
  private readonly focusable = signal(false);
  readonly canFocus = this.focusable.asReadonly();
  readonly focused = computed(() => this.focusWanted() && this.focusable());

  constructor() {
    ConnectionScope.onLeave(() => this.clear());
  }

  enter(computer: string, session: string): void {
    this.session.set(session);
    if (this.computer() === computer) return;
    this.computer.set(computer);
    this.sessionQuery.set('');
    this.showArchived.set(false);
  }

  offerFocus(computer: string, compact: boolean): void {
    this.focusable.set(!!computer && !compact);
  }

  toggleFocus(): void {
    if (!this.focusable()) return;
    const wanted = !this.focusWanted();
    this.focusWanted.set(wanted);
    this.focusChoice.write(wanted);
  }

  setFleetStatus(value: string | undefined): void {
    this.fleetStatus.set(value ?? 'all');
    this.connection.write(value);
  }

  clear(): void {
    this.computer.set('');
    this.session.set('');
    this.fleetTeam.set('');
    this.fleetQuery.set('');
    this.setFleetStatus('all');
    this.sessionQuery.set('');
    this.showArchived.set(false);
  }
}
