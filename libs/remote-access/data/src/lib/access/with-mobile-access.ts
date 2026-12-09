import { Injector, computed, inject } from '@angular/core';
import {
  patchState,
  signalStoreFeature,
  type,
  withComputed,
  withMethods,
  type SignalStoreFeatureType,
} from '@ngrx/signals';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { CloudNativeError } from '@pi-kit/remote-platform';
import type { AccountDeletionResult } from '@pi-kit/remote-protocol';
import { CloudInvitationLink } from '@pi-kit/remote-ui';
import { DirectRemote } from '../direct-remote';
import { MobileCloudSession } from '../mobile-cloud-session';
import { AccessPolicy, type RemoteMobileConnection } from './access-state';
import { withAccessSession } from './with-access-session';

export function withMobileAccess<_>() {
  return signalStoreFeature(
    type<SignalStoreFeatureType<typeof withAccessSession>>(),
    withComputed((store) => ({
      signInUrl: computed(() => {
        const url = store.browserSignInUrl();
        return url && store.switchAccount() ? url + '?switch=1' : url;
      }),
      recentSignInUrl: computed(() => {
        const url = store.browserSignInUrl();
        return url ? url + '?switch=1' : '';
      }),
      cloudOrigin: computed(() => {
        const connection = store.connection();
        if (connection && connection.mode !== 'browser') return connection.origin;
        return store.browserOrigin() || connection?.origin || '';
      }),
    })),
    withMethods((store) => {
      const injector = inject(Injector);
      const mobile = (): MobileCloudSession => injector.get(MobileCloudSession);
      let restored: Promise<void> | undefined;
      let described = '';

      const depart = async (): Promise<void> => {
        await Promise.all([...store._departures].map((task) => task().catch(() => undefined)));
      };
      const restoreMobile = async (): Promise<void> => {
        patchState(store, { restoring: true });
        try {
          const connection = await mobile().restore();
          if (connection) store.activate(connection);
        } catch (error) {
          patchState(store, { error: { key: CloudNativeError.key(error, 'cloud.access.restoreFailed') } });
        } finally {
          patchState(store, { restoring: false });
        }
      };

      return {
        restore(signInResult: string | null = null): Promise<void> {
          if (restored) return restored;
          const attempt = store._native
            ? restoreMobile()
            : store.restoreBrowser(window.location.origin, signInResult).then((answered) => {
                if (!answered && restored === attempt) restored = undefined;
              });
          restored = attempt;
          return attempt;
        },
        async signInHosted(): Promise<void> {
          if (store.signingIn()) return;
          patchState(store, { signingIn: true, error: null });
          try {
            const connection = await mobile().signIn(AccessPolicy.hostedCloud, store.switchAccount());
            if (connection) store.activate(connection);
          } catch (error) {
            patchState(store, { error: CloudProblem.of(error, 'cloud.access.signIn.failed') });
          } finally {
            patchState(store, { signingIn: false });
          }
        },
        async signOut(): Promise<boolean> {
          const connection = store.connection();
          if (connection?.mode !== 'mobile') {
            await depart();
            return store.disconnect();
          }
          if (store.signingOut()) return false;
          patchState(store, { signingOut: true });
          try {
            await depart();
            const revoked = await mobile().signOut(connection.origin, connection.session.token);
            if (store.connection() !== connection) return false;
            store.terminate();
            if (!revoked) patchState(store, { error: { key: 'cloud.access.signOut.unconfirmed' } });
            return true;
          } catch (error) {
            patchState(store, { error: { key: CloudNativeError.key(error, 'cloud.access.signOut.failed') } });
            return false;
          } finally {
            patchState(store, { signingOut: false });
          }
        },
        async signInAgain(): Promise<boolean> {
          const connection = store.connection();
          if (connection?.mode !== 'mobile' || store.signingIn()) return false;
          patchState(store, { signingIn: true });
          try {
            const renewed = await mobile().signIn(connection.origin, true);
            if (!renewed) return false;
            store.activate(renewed);
            void mobile().retire(connection.origin, connection.session.token);
            return true;
          } catch (error) {
            throw new CloudProblem(CloudProblem.of(error, 'cloud.access.signIn.failed'));
          } finally {
            patchState(store, { signingIn: false });
          }
        },
        async forgetAccount(identity: AccountDeletionResult['identity']): Promise<void> {
          const connection = store.connection();
          await depart();
          if (connection?.mode === 'mobile')
            await mobile()
              .forget()
              .catch(() => undefined);
          injector.get(DirectRemote).forget();
          CloudInvitationLink.clear();
          store.terminate();
          patchState(store, { accountDeleted: identity, switchAccount: false });
        },
        async describe(): Promise<void> {
          const origin = store.connection()?.origin ?? AccessPolicy.hostedCloud;
          if (!store._native || described === origin) return;
          described = origin;
          const privacyUrl = await mobile()
            .privacyUrl(origin)
            .catch(() => '');
          if (described === origin) patchState(store, { privacyUrl });
        },
        async _renew(connection: RemoteMobileConnection): Promise<void> {
          const renewal = await mobile().renewIfDue(connection);
          if (store.connection() !== connection) return;
          if (renewal === null) store.expireSession(connection);
          else if (renewal) store.renewMobile(connection, renewal);
        },
        _forgetMobile(): void {
          void mobile()
            .clear()
            .catch(() => undefined);
        },
      };
    }),
  );
}
