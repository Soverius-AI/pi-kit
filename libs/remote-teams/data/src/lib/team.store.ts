import { effect, untracked } from '@angular/core';
import { patchState, signalStore, withHooks, withMethods } from '@ngrx/signals';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { withTeamActions } from './teams/with-team-actions';
import { withTeamState, type ComputerRemoval } from './teams/with-team-state';

export type { ComputerRemoval } from './teams/with-team-state';

export const TeamStore = signalStore(
  { providedIn: 'root' },
  withTeamState(),
  withTeamActions(),
  withMethods((store) => ({
    requestRemoval(removal: ComputerRemoval): void {
      if (!store.removing()) patchState(store, { removal });
    },
    cancelRemoval(): void {
      if (!store.removing()) patchState(store, { removal: null });
    },
    async confirmRemoval(): Promise<ComputerRemoval> {
      const removal = store.removal();
      if (!removal || store.removing()) throw new CloudProblem({ key: 'cloud.teams.computers.removeFailed' });
      patchState(store, { removing: true });
      try {
        await store._api.removeComputer(removal.teamId, removal.id, new AbortController().signal);
        store._accounts.forgetComputer(removal.teamId, removal.id);
        const team = store.team();
        if (team?.id === removal.teamId) {
          store._scope.reads++;
          patchState(store, { team: { ...team, remotes: team.remotes.filter(({ id }) => id !== removal.id) } });
        }
        patchState(store, { removal: null });
        return removal;
      } catch (error) {
        throw new CloudProblem(CloudProblem.of(error, 'cloud.teams.computers.removeFailed'));
      } finally {
        patchState(store, { removing: false });
      }
    },
  })),
  withHooks((store) => ({
    onInit(): void {
      effect(() => {
        const account = store._accounts.account();
        const availability = store._accounts.availability();
        untracked(() => {
          const selected = store.selected();
          if (!account) {
            if (selected && availability === 'unknown') {
              store.close();
              patchState(store, { removal: null });
            }
            return;
          }
          if (!selected) return;
          const membership = account.teams.find(({ id }) => id === selected);
          if (!membership) {
            store.close();
            return;
          }
          const team = store.team();
          if (!team) {
            void store.retry();
            return;
          }
          const remotes = new Set(account.remotes.filter(({ teamId }) => teamId === team.id).map(({ id }) => id));
          if (
            membership.role !== team.role ||
            remotes.size !== team.remotes.length ||
            team.remotes.some(({ id }) => !remotes.has(id))
          )
            void store.refresh();
        });
      });
    },
    onDestroy: () => store.close(),
  })),
);
export type TeamStoreType = InstanceType<typeof TeamStore>;
