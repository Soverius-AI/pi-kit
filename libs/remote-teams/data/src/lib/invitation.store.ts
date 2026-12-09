import { computed, effect, inject, untracked } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { CloudInvitationLink, type CloudInvitationAddress } from '@pi-kit/remote-ui';
import { CloudAccountStore } from './account.store';

export type InvitationLanding =
  | { kind: 'sessions'; team: string }
  | { kind: 'computer'; team: string; host: string }
  | { kind: 'team'; team: string };

export const TeamInvitationStore = signalStore(
  { providedIn: 'root' },
  withState({ _token: null as string | null, _mobile: undefined as CloudInvitationAddress | undefined }),
  withProps(() => ({ _access: inject(RemoteAccessStore) })),
  withComputed((store) => {
    const foreign = computed(() => {
      const origin = store._access.connection()?.origin;
      const mobile = store._mobile();
      return !!origin && !!mobile && mobile.origin !== origin;
    });
    return {
      _foreign: foreign,
      token: computed(() => (foreign() ? null : store._token())),
      mobile: computed(() => (foreign() ? undefined : store._mobile())),
    };
  }),
  withMethods((store) => {
    const access = store._access;
    const accounts = inject(CloudAccountStore);
    const native = inject(CloudPlatform).native;
    const forget = (): void => {
      CloudInvitationLink.clear();
      patchState(store, { _token: null, _mobile: undefined });
    };

    return {
      _forget: forget,
      capture(fragment: string | null): string | null {
        if (!native) patchState(store, { _token: CloudInvitationLink.take(fragment) });
        return store.token();
      },
      review(value: string): void {
        const link = CloudInvitationLink.parse(value);
        if (!link || link.origin !== access.connection()?.origin)
          throw new CloudProblem({ key: 'cloud.teams.join.wrongLink' });
        if (native) patchState(store, { _mobile: link });
        else CloudInvitationLink.remember(link.token);
        patchState(store, { _token: link.token });
      },
      receive(invitation: CloudInvitationAddress | undefined): void {
        patchState(store, { _mobile: invitation, _token: invitation?.token ?? null });
      },
      dismiss(): void {
        access.keepAccount();
        forget();
      },
      async joined(team: string): Promise<InvitationLanding> {
        const connection = access.connection();
        access.keepAccount();
        forget();
        const remotes = ((await accounts.reload()) ?? accounts.account())?.remotes.filter(
          ({ teamId }) => teamId === team,
        );
        if (connection?.mode === 'mobile' && remotes?.length) return { kind: 'sessions', team };
        const connected = remotes?.filter((remote) => remote.connected) ?? [];
        if (connected.length === 1) return { kind: 'computer', team, host: connected[0].id };
        return (remotes?.length ?? 0) > 1 ? { kind: 'sessions', team } : { kind: 'team', team };
      },
    };
  }),
  withHooks((store) => ({
    onInit(): void {
      effect(() => {
        if (store._foreign()) untracked(() => store._forget());
      });
      store._access.beforeSignOut(async () => {
        if (!store._access.switchAccount()) store._forget();
      });
    },
  })),
);
