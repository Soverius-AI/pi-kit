import { inject } from '@angular/core';
import { patchState, signalStoreFeature, withMethods, withProps, withState } from '@ngrx/signals';
import { CloudHttp, CloudProblem } from '@pi-kit/remote-cloud-http';
import { CloudPlatform } from '@pi-kit/remote-platform';
import { parseCloudOrigin, RemoteBrowserSessionSchema, RemoteSessionSchema } from '@pi-kit/remote-protocol';
import { AccessPolicy, initialAccess, type RemoteConnection, type RemoteMobileConnection } from './access-state';

export function withAccessSession() {
  return signalStoreFeature(
    withState(initialAccess),
    withProps(() => ({ _native: inject(CloudPlatform).native, _departures: new Set<() => Promise<void>>() })),
    withMethods((store) => {
      let expiry: ReturnType<typeof setTimeout> | undefined;
      let sessionScope = new AbortController();

      const terminate = (expired = false): void => {
        sessionScope.abort();
        sessionScope = new AbortController();
        clearTimeout(expiry);
        if (store._native) CloudHttp.setMobileSession();
        patchState(store, { connection: null, error: null, expired, connecting: false });
      };
      const expireSession = (connection: RemoteConnection): void => {
        if (store.connection() === connection) terminate(true);
      };
      const scheduleExpiry = (connection: RemoteConnection): void => {
        clearTimeout(expiry);
        expiry = setTimeout(() => expireSession(connection), Math.max(0, connection.session.expiresAt - Date.now()));
      };
      const activate = (connection: RemoteConnection): RemoteConnection => {
        if (connection.mode === 'mobile')
          CloudHttp.setMobileSession({ origin: connection.origin, token: connection.session.token });
        patchState(store, { connection, error: null, expired: false, accountDeleted: null, switchAccount: false });
        scheduleExpiry(connection);
        return connection;
      };

      return {
        async restoreBrowser(origin: string, signInResult: string | null): Promise<boolean> {
          const { signal } = sessionScope;
          patchState(store, { unreachable: false });
          try {
            const response = await fetch('/api/remote/auth/session', {
              signal: CloudHttp.signal(5000, signal),
              redirect: 'error',
            });
            if (!response.ok) throw new CloudProblem({ key: 'cloud.access.entry.unreachable' });
            const { signInEnabled, signInOrigin, registrationEnabled, accountSecurityUrl, privacyUrl, expiresAt } =
              RemoteBrowserSessionSchema.parse(await response.json());
            if (signal.aborted) return true;
            const signInOriginUrl = parseCloudOrigin(signInOrigin ?? origin);
            patchState(store, { browserOrigin: signInOriginUrl ?? origin, privacyUrl: privacyUrl ?? '' });
            if (signInEnabled && signInOriginUrl) {
              patchState(store, {
                browserSignInUrl: `${signInOriginUrl}/api/remote/auth/login`,
                browserRegistrationUrl: registrationEnabled ? `${signInOriginUrl}/api/remote/auth/register` : '',
                accountSecurityUrl: accountSecurityUrl ?? '',
              });
            }
            if (store.connecting() || store.connection()) return true;
            if (expiresAt !== null && expiresAt > Date.now()) {
              activate({ mode: 'browser', origin, session: { expiresAt } });
              return true;
            }
            const problem = AccessPolicy.signInProblems.get(signInResult ?? '');
            if (problem) patchState(store, { error: { key: problem } });
            return true;
          } catch {
            if (signal.aborted || store.connection()) return true;
            patchState(store, { unreachable: true, error: { key: 'cloud.access.entry.unreachable' } });
            return false;
          }
        },
        async pair(service: string, code: string): Promise<RemoteConnection> {
          if (store.connecting()) throw new CloudProblem({ key: 'cloud.access.pairing.failed' });
          const { signal } = sessionScope;
          patchState(store, { connecting: true, error: null });
          try {
            const origin = parseCloudOrigin(service);
            if (!origin) throw new CloudProblem({ key: 'cloud.access.pairing.address' });
            const response = await fetch(`${origin}/api/remote/pair`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code: code.trim() }),
              signal: CloudHttp.signal(10_000, signal),
              redirect: 'error',
            });
            if (response.status === 401) throw new CloudProblem({ key: 'cloud.access.pairing.invalidCode' });
            if (response.status === 400) throw new CloudProblem({ key: 'cloud.access.pairing.missingCode' });
            if (!response.ok) throw new CloudProblem({ key: 'cloud.access.pairing.failed' });
            const session = RemoteSessionSchema.parse(await response.json());
            signal.throwIfAborted();
            return activate({ mode: 'paired', origin, session });
          } catch (error) {
            throw new CloudProblem(CloudProblem.of(error, 'cloud.access.pairing.unreachable'));
          } finally {
            if (!signal.aborted) patchState(store, { connecting: false });
          }
        },
        async disconnect(): Promise<boolean> {
          const connection = store.connection();
          if (connection?.mode === 'paired') {
            await fetch(`${connection.origin}/api/remote/pair/disconnect`, {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + connection.session.token },
              signal: CloudHttp.signal(3000, sessionScope.signal),
              credentials: 'omit',
              redirect: 'error',
            }).catch(() => undefined);
          }
          if (connection?.mode === 'browser') {
            const { signal } = sessionScope;
            const signedOut = await fetch('/api/remote/auth/logout', {
              method: 'POST',
              signal: CloudHttp.signal(5000, signal),
              redirect: 'error',
            }).then(
              (response) => response.ok,
              () => false,
            );
            if (!signedOut) {
              if (!signal.aborted && store.connection() === connection)
                patchState(store, { error: { key: 'cloud.access.signOut.failed' } });
              return false;
            }
          }
          if (store.connection() !== connection) return false;
          terminate();
          return true;
        },
        renewMobile(connection: RemoteMobileConnection, expiresAt: number): void {
          if (store.connection() !== connection || expiresAt <= connection.session.expiresAt) return;
          connection.session.expiresAt = expiresAt;
          scheduleExpiry(connection);
        },
        beforeSignOut(task: () => Promise<void>): void {
          store._departures.add(task);
        },
        requestAccountSwitch(): void {
          patchState(store, { switchAccount: true });
        },
        keepAccount(): void {
          patchState(store, { switchAccount: false });
        },
        report(problem: string): void {
          patchState(store, { error: { key: problem } });
        },
        activate,
        expireSession,
        terminate,
      };
    }),
  );
}
