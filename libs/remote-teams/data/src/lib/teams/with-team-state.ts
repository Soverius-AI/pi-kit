import { inject } from '@angular/core';
import { patchState, signalStoreFeature, withMethods, withProps, withState } from '@ngrx/signals';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import type { RemoteTeamDetail } from '@pi-kit/remote-protocol';
import { CloudAccountStore } from '../account.store';
import { CloudTeamsApi } from './teams-api';

export type ComputerRemoval = { teamId: string; id: string; name: string };

export class TeamScope {
  current = new AbortController();
  reads = 0;
  opening?: { id: string; done: Promise<void> };

  renew(): void {
    this.current.abort();
    this.current = new AbortController();
    this.opening = undefined;
  }
}

export function withTeamState() {
  return signalStoreFeature(
    withState({
      selected: '',
      team: null as RemoteTeamDetail | null,
      busy: false,
      error: null as CloudMessage | null,
      removal: null as ComputerRemoval | null,
      removing: false,
    }),
    withProps(() => ({
      _api: new CloudTeamsApi(),
      _accounts: inject(CloudAccountStore),
      _scope: new TeamScope(),
    })),
    withMethods((store) => {
      const close = (): void => {
        store._scope.renew();
        patchState(store, { selected: '', team: null, error: null, busy: false });
      };
      const read = async (id: string, signal: AbortSignal, problem: string): Promise<void> => {
        const number = ++store._scope.reads;
        try {
          const team = await store._api.team(id, signal);
          if (!signal.aborted && number === store._scope.reads) patchState(store, { team, error: null });
        } catch (error) {
          if (signal.aborted) return;
          patchState(store, { error: { key: problem } });
          throw error instanceof CloudProblem ? error : new CloudProblem({ key: problem });
        }
      };

      const load = (id: string): Promise<void> => {
        const scope = store._scope;
        const done = read(id, scope.current.signal, 'cloud.teams.problems.open').finally(() => {
          if (scope.opening?.done === done) scope.opening = undefined;
        });
        scope.opening = { id, done };
        return done;
      };

      return {
        close,
        _read: (id: string, signal: AbortSignal, problem: string): Promise<void> =>
          read(id, signal, problem).catch(() => undefined),
        open(id: string): Promise<void> {
          if (store.team()?.id === id) return Promise.resolve();
          const opening = store._scope.opening;
          if (opening?.id === id) return opening.done;
          close();
          patchState(store, { selected: id });
          return load(id);
        },
        async retry(): Promise<void> {
          const id = store.selected();
          if (!id || store.team() || !store.error() || store._scope.opening) return;
          await load(id).catch(() => undefined);
        },
        async refresh(): Promise<void> {
          const team = store.team();
          if (!team || store.busy()) return;
          await read(team.id, store._scope.current.signal, 'cloud.teams.problems.refreshMembers').catch(
            () => undefined,
          );
        },
      };
    }),
  );
}
