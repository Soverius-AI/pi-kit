import { inject } from '@angular/core';
import { type CanActivateFn } from '@angular/router';
import { RemoteAccessStore } from '@pi-kit/remote-access/data';
import { CloudAccountStore, TeamInvitationStore, TeamStore } from '@pi-kit/remote-teams/data';
import { CloudNotices } from '@pi-kit/remote-ui';
import { CloudLanding } from './cloud-landing';

export class CloudGuards {
  static readonly home: CanActivateFn = async (route) => {
    const access = inject(RemoteAccessStore);
    const invitations = inject(TeamInvitationStore);
    const landing = inject(CloudLanding);
    await access.restore(route.queryParamMap.get('signIn'));
    invitations.capture(route.fragment);
    return landing.home();
  };

  static readonly signedOut: CanActivateFn = async () => {
    const access = inject(RemoteAccessStore);
    const invitations = inject(TeamInvitationStore);
    const landing = inject(CloudLanding);
    await access.restore();
    invitations.capture(null);
    return access.connection() ? landing.home() : true;
  };

  static readonly signedIn: CanActivateFn = async () => {
    const access = inject(RemoteAccessStore);
    const landing = inject(CloudLanding);
    await access.restore();
    return access.connection() ? true : landing.entry();
  };

  static readonly restored: CanActivateFn = async () => {
    await inject(RemoteAccessStore).restore();
    return true;
  };

  static readonly account: CanActivateFn = async () => {
    const access = inject(RemoteAccessStore);
    const landing = inject(CloudLanding);
    await access.restore();
    const connection = access.connection();
    if (!connection) return landing.entry();
    return connection.mode === 'paired' ? landing.home() : true;
  };

  static readonly invited: CanActivateFn = async () => {
    const access = inject(RemoteAccessStore);
    const invitations = inject(TeamInvitationStore);
    const landing = inject(CloudLanding);
    await access.restore();
    const connection = access.connection();
    if (!connection) return landing.entry();
    return invitations.capture(null) && connection.mode !== 'paired' ? true : landing.home();
  };

  static readonly member: CanActivateFn = async () => {
    const access = inject(RemoteAccessStore);
    const accounts = inject(CloudAccountStore);
    const landing = inject(CloudLanding);
    await access.restore();
    if (!access.connection()) return landing.entry();
    return (await accounts.settle())?.teams.length ? true : landing.home();
  };

  static readonly team: CanActivateFn = async (route) => {
    const access = inject(RemoteAccessStore);
    const teams = inject(TeamStore);
    const notices = inject(CloudNotices);
    const landing = inject(CloudLanding);
    const team = route.paramMap.get('team') ?? '';
    await access.restore();
    if (!access.connection()) return landing.entry();
    const elsewhere = await landing.team(team);
    if (elsewhere) {
      notices.show({ key: 'cloud.workspace.shell.accessChanged' });
      return elsewhere;
    }
    void teams.open(team).catch(() => undefined);
    return true;
  };

  static readonly owner: CanActivateFn = async (route) => {
    const access = inject(RemoteAccessStore);
    const accounts = inject(CloudAccountStore);
    const landing = inject(CloudLanding);
    const team = route.paramMap.get('team');
    await access.restore();
    const account = access.connection() ? await accounts.settle() : null;
    return account?.teams.some(({ id, role }) => id === team && role === 'owner') ? true : landing.home();
  };
}
