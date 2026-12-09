import { computed, effect, inject, untracked } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from '@ngrx/signals';
import { RemoteAccessStore, type RemoteConnection } from '@pi-kit/remote-access/api';
import { CloudProblem, CloudRequestError } from '@pi-kit/remote-cloud-http';
import type { RemoteCloud } from '@pi-kit/remote-protocol';
import { CloudTeamsApi } from './teams/teams-api';

export type CloudAvailability = 'unknown' | 'ready' | 'personal-only' | 'expired' | 'unavailable';

export class MembershipPolicy {
  static readonly refreshMs = 5000;
  static readonly enrollmentRefreshMs = 1500;
}

export const CloudAccountStore = signalStore(
  { providedIn: 'root' },
  withState({
    account: null as RemoteCloud | null,
    availability: 'unknown' as CloudAvailability,
    creating: false,
    awaitingComputer: false,
    deletedTeams: [] as readonly string[],
  }),
  withComputed((store) => ({
    stale: computed(() => store.availability() === 'unavailable'),
  })),
  withMethods((store) => {
    const api = new CloudTeamsApi();
    const access = inject(RemoteAccessStore);
    let scope = new AbortController();
    let request = 0;
    let refreshing: { connection: RemoteConnection; done: Promise<void> } | undefined;

    const load = async (connection: RemoteConnection): Promise<void> => {
      const { signal } = scope;
      const number = ++request;
      try {
        const account = await api.account(signal);
        if (signal.aborted || number !== request) return;
        patchState(store, { account, availability: 'ready' });
      } catch (error) {
        if (signal.aborted || number !== request) return;
        const status = error instanceof CloudRequestError ? error.status : undefined;
        patchState(store, {
          availability: status === 401 ? 'expired' : status === 404 ? 'personal-only' : 'unavailable',
        });
        if (status === 401) access.expireSession(connection);
      }
    };
    const refresh = (): Promise<void> => {
      const connection = access.connection();
      if (!connection || connection.mode === 'paired' || store.availability() === 'personal-only')
        return Promise.resolve();
      if (refreshing?.connection === connection) return refreshing.done;
      const current = { connection, done: Promise.resolve() };
      current.done = load(connection).finally(() => {
        if (refreshing === current) refreshing = undefined;
      });
      refreshing = current;
      return current.done;
    };

    return {
      refresh,
      async settle(): Promise<RemoteCloud | null> {
        if (store.availability() === 'unknown') await refresh();
        return store.account();
      },
      async reload(): Promise<RemoteCloud | null> {
        await refreshing?.done;
        await refresh();
        return store.account();
      },
      async createTeam(name: string): Promise<string> {
        if (store.creating()) throw new CloudProblem({ key: 'cloud.teams.problems.create' });
        const { signal } = scope;
        patchState(store, { creating: true });
        try {
          const team = await api.createTeam(name, signal);
          const account = store.account();
          if (!signal.aborted && account && !account.teams.some(({ id }) => id === team.id)) {
            request++;
            patchState(store, { account: { ...account, teams: [...account.teams, team] } });
          }
          void refresh();
          return team.id;
        } catch (error) {
          throw new CloudProblem(CloudProblem.of(error, 'cloud.teams.problems.create'));
        } finally {
          if (!signal.aborted) patchState(store, { creating: false });
        }
      },
      forgetTeam(team: string): void {
        const account = store.account();
        if (!account) return;
        request++;
        patchState(store, {
          deletedTeams: [...store.deletedTeams(), team],
          account: {
            ...account,
            teams: account.teams.filter(({ id }) => id !== team),
            remotes: account.remotes.filter(({ teamId }) => teamId !== team),
          },
        });
      },
      forgetComputer(team: string, host: string): void {
        const account = store.account();
        if (!account) return;
        request++;
        patchState(store, {
          account: { ...account, remotes: account.remotes.filter(({ id, teamId }) => id !== host || teamId !== team) },
        });
      },
      awaitComputer(awaiting: boolean): void {
        patchState(store, { awaitingComputer: awaiting });
      },
      clear(): void {
        scope.abort();
        scope = new AbortController();
        refreshing = undefined;
        patchState(store, {
          account: null,
          availability: 'unknown',
          creating: false,
          awaitingComputer: false,
          deletedTeams: [],
        });
      },
    };
  }),
  withHooks((store) => {
    const access = inject(RemoteAccessStore);
    let seen: RemoteConnection | null = null;
    return {
      onInit(): void {
        effect(() => {
          const connection = access.connection();
          untracked(() => {
            if (seen && seen !== connection) store.clear();
            seen = connection;
            if (connection && connection.mode !== 'paired') void store.refresh();
          });
        });
        effect((onCleanup) => {
          const connection = access.connection();
          if (!connection || connection.mode === 'paired') return;
          const timer = setInterval(
            () => void store.refresh(),
            store.awaitingComputer() ? MembershipPolicy.enrollmentRefreshMs : MembershipPolicy.refreshMs,
          );
          onCleanup(() => clearInterval(timer));
        });
      },
      onDestroy: () => store.clear(),
    };
  }),
);
export type CloudAccountStoreType = InstanceType<typeof CloudAccountStore>;
