import { effect, inject, untracked } from '@angular/core';
import { patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';
import { CloudHttp, CloudProblem } from '@pi-kit/remote-cloud-http';
import { CloudPlatform } from '@pi-kit/remote-platform';
import {
  AccountDeletionPreviewSchema,
  AccountDeletionResultSchema,
  type AccountDeletionPreview,
  type AccountDeletionRequest,
  type AccountDeletionResult,
} from '@pi-kit/remote-protocol';
import { RemoteAccessStore } from './remote-access.store';

export class AccountDeletionApi {
  private readonly http = new CloudHttp('/account/deletion');

  async preview(signal: AbortSignal): Promise<AccountDeletionPreview> {
    return AccountDeletionPreviewSchema.parse(
      await this.http.json('', { signal }, (response) =>
        CloudHttp.problem(response, 'cloud.access.account.delete.previewFailed'),
      ),
    );
  }

  async confirm(body: AccountDeletionRequest, signal: AbortSignal): Promise<AccountDeletionResult> {
    return AccountDeletionResultSchema.parse(
      await this.http.json('', { method: 'POST', body, signal, timeout: 30_000 }, (response) =>
        CloudHttp.problem(response, 'cloud.access.account.delete.failed'),
      ),
    );
  }
}

export class AccountDeletionIntent {
  private static readonly key = 'pi-kit.cloud.account-deletion';

  static keep(): void {
    try {
      sessionStorage.setItem(AccountDeletionIntent.key, '1');
    } catch {
      return;
    }
  }

  static take(): boolean {
    try {
      const kept = sessionStorage.getItem(AccountDeletionIntent.key) === '1';
      sessionStorage.removeItem(AccountDeletionIntent.key);
      return kept;
    } catch {
      return false;
    }
  }
}

export const AccountDeletionStore = signalStore(
  { providedIn: 'root' },
  withState({ plan: null as AccountDeletionPreview | null, loading: false, deleting: false }),
  withMethods((store) => {
    const access = inject(RemoteAccessStore);
    const platform = inject(CloudPlatform);
    const api = new AccountDeletionApi();
    const signInRequired = 'cloud.errors.identity.recent-sign-in-required';
    const changed = 'cloud.errors.identity.deletion-changed';
    let scope = new AbortController();

    const refused = (error: unknown, code: string): boolean =>
      error instanceof CloudProblem && 'key' in error.detail && error.detail.key === code;
    const read = async (): Promise<void> => {
      const { signal } = scope;
      const plan = await api.preview(signal);
      if (!signal.aborted) patchState(store, { plan });
    };

    return {
      async open(): Promise<void> {
        if (store.loading() || store.deleting()) return;
        scope.abort();
        scope = new AbortController();
        const { signal } = scope;
        patchState(store, { plan: null, loading: true });
        try {
          await read();
        } catch (error) {
          throw new CloudProblem(CloudProblem.of(error, 'cloud.access.account.delete.previewFailed'));
        } finally {
          if (!signal.aborted) patchState(store, { loading: false });
        }
      },
      close(): void {
        if (store.deleting()) return;
        scope.abort();
        scope = new AbortController();
        patchState(store, { plan: null, loading: false });
      },
      async confirm(typed: string): Promise<void> {
        const plan = store.plan();
        if (!plan || store.deleting()) throw new CloudProblem({ key: 'cloud.access.account.delete.failed' });
        const email = typed.trim();
        if (email.toLowerCase() !== plan.email.toLowerCase())
          throw new CloudProblem({ key: 'cloud.access.account.delete.emailMismatch' });
        const { signal } = scope;
        patchState(store, { deleting: true });
        try {
          const { identity } = await api.confirm({ email, teams: plan.teams.map(({ id }) => id) }, signal);
          patchState(store, { plan: null });
          await access.forgetAccount(identity);
        } catch (error) {
          if (refused(error, signInRequired) && !signal.aborted)
            patchState(store, { plan: { ...plan, signIn: 'required' } });
          if (refused(error, changed)) await read().catch(() => undefined);
          throw new CloudProblem(CloudProblem.of(error, 'cloud.access.account.delete.failed'));
        } finally {
          patchState(store, { deleting: false });
        }
      },
      async signInAgain(): Promise<void> {
        const connection = access.connection();
        AccountDeletionIntent.keep();
        if (connection?.mode === 'browser') {
          await platform.signIn(access.recentSignInUrl());
          return;
        }
        try {
          if (await access.signInAgain()) await read().catch(() => undefined);
          else AccountDeletionIntent.take();
        } catch (error) {
          AccountDeletionIntent.take();
          throw new CloudProblem(CloudProblem.of(error, 'cloud.access.signIn.failed'));
        }
      },
    };
  }),
  withHooks((store) => {
    const access = inject(RemoteAccessStore);
    return {
      onInit(): void {
        effect(() => {
          if (!access.connection()) untracked(() => store.close());
        });
      },
    };
  }),
);
export type AccountDeletionStoreType = InstanceType<typeof AccountDeletionStore>;
