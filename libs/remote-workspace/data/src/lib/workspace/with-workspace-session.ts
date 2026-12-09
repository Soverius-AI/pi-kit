import { effect, inject, untracked } from '@angular/core';
import { signalStoreFeature, type, withHooks, withMethods, type SignalStoreFeatureType } from '@ngrx/signals';
import { RemoteAccessStore, type RemoteConnection } from '@pi-kit/remote-access/api';
import { CloudAccountStore } from '@pi-kit/remote-teams/api';
import { withWorkspaceDrafts } from './with-workspace-drafts';

export function withWorkspaceSession<_>() {
  return signalStoreFeature(
    type<SignalStoreFeatureType<typeof withWorkspaceDrafts>>(),
    withMethods((store) => {
      const access = inject(RemoteAccessStore);
      return {
        openComputer(host: string): void {
          const connection = access.connection();
          if (connection && host) store.followHost(connection, host, () => access.expireSession(connection));
          else store.disconnect();
        },
      };
    }),
    withHooks((store) => {
      const access = inject(RemoteAccessStore);
      const accounts = inject(CloudAccountStore);
      let current: RemoteConnection | null = null;
      let owner = '';

      const leave = (expired: boolean): void => {
        if (expired && current?.mode === 'mobile' && owner) store.suspend(owner);
        else store.reset();
        owner = '';
      };

      return {
        onInit(): void {
          effect(() => {
            const connection = access.connection();
            const expired = access.expired();
            const subject = accounts.account()?.subject;
            untracked(() => {
              if (current && current !== connection) leave(expired && !connection);
              if (connection && connection !== current && connection.mode !== 'mobile') store.reset();
              current = connection;
              if (connection?.mode !== 'mobile' || !subject || owner) return;
              owner = connection.origin + '\n' + subject;
              store.resume(owner);
            });
          });
        },
      };
    }),
  );
}
