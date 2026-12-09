import { patchState, signalStoreFeature, type, withMethods, type SignalStoreFeatureType } from '@ngrx/signals';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import type { RemoteHostPolicy, RemoteMemberRole, RemoteSkillInstall } from '@pi-kit/remote-protocol';
import { withTeamState } from './with-team-state';

export function withTeamActions<_>() {
  return signalStoreFeature(
    type<SignalStoreFeatureType<typeof withTeamState>>(),
    withMethods((store) => {
      const api = store._api;
      const change = async (
        request: (team: string, signal: AbortSignal) => Promise<void>,
        applied?: (team: string) => void,
      ): Promise<void> => {
        const team = store.team();
        if (!team || store.busy()) throw new CloudProblem({ key: 'cloud.teams.problems.change' });
        const { signal } = store._scope.current;
        patchState(store, { busy: true, error: null });
        try {
          await request(team.id, signal);
          if (signal.aborted) return;
          if (applied) applied(team.id);
          else await store._read(team.id, signal, 'cloud.teams.problems.savedNotRefreshed');
        } catch (error) {
          if (signal.aborted) return;
          throw new CloudProblem(CloudProblem.of(error, 'cloud.teams.problems.change'));
        } finally {
          if (!signal.aborted) patchState(store, { busy: false });
        }
      };

      return {
        deleteTeam(name: string): Promise<void> {
          return change(
            (team, signal) => api.deleteTeam(team, name, signal),
            (team) => {
              store._accounts.forgetTeam(team);
              store.close();
            },
          );
        },
        saveMember(subject: string, role: RemoteMemberRole): Promise<void> {
          return change((team, signal) => api.saveMember(team, subject, role, signal));
        },
        moveMember(subject: string, role: RemoteMemberRole, destination: string): Promise<void> {
          return change((team, signal) => api.moveMember(team, { subject, role, destination }, signal));
        },
        removeMember(subject: string): Promise<void> {
          return change((team, signal) => api.removeMember(team, subject, signal));
        },
        transferOwnership(subject: string): Promise<void> {
          return change((team, signal) => api.transferOwnership(team, subject, signal));
        },
        replaceSkills(skills: readonly string[]): Promise<void> {
          return change((team, signal) => api.replaceSkills(team, skills, signal));
        },
        saveSkillInstall(install: RemoteSkillInstall): Promise<void> {
          return change((team, signal) => api.saveSkillInstall(team, install, signal));
        },
        removeSkillInstall(name: string): Promise<void> {
          return change((team, signal) => api.removeSkillInstall(team, name, signal));
        },
        setProviderKey(provider: string, value: string): Promise<void> {
          return change((team, signal) => api.setProviderKey(team, provider, value, signal));
        },
        removeProviderKey(provider: string): Promise<void> {
          return change((team, signal) => api.removeProviderKey(team, provider, signal));
        },
        setHostPolicy(policy: RemoteHostPolicy): Promise<void> {
          return change((team, signal) => api.setHostPolicy(team, policy, signal));
        },
      };
    }),
  );
}
