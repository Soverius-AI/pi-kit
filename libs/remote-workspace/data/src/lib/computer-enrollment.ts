import { patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';
import { ConnectionScope } from '@pi-kit/remote-access/api';
import { CloudHttp, CloudProblem, CloudRequestError } from '@pi-kit/remote-cloud-http';
import {
  RemoteEnrollmentSchema,
  RemoteWorkspaceGrantSchema,
  type RemoteEnrollment,
  type RemoteFleetHost,
  type RemoteWorkspaceGrant,
} from '@pi-kit/remote-protocol';
import { ComputerSetup, type ComputerMode } from './computer-setup';

export type PendingEnrollment = {
  team: string;
  name: string;
  mode: ComputerMode;
  host: string;
  earlier: readonly string[];
  grant?: RemoteWorkspaceGrant;
  connector?: RemoteEnrollment;
};

export class ComputerEnrollment {
  static readonly failed = 'cloud.workspace.setup.connect.failed';
  static readonly codeUnknown = 'cloud.errors.host.setup-code-unknown';
  static readonly codeUsed = 'cloud.errors.host.setup-code-used';

  static refusal(error: unknown): string {
    const detail = error instanceof CloudProblem ? error.detail : undefined;
    return detail && 'key' in detail ? detail.key : '';
  }

  static covers(
    pending: PendingEnrollment | null,
    team: string,
    name: string,
    mode: ComputerMode,
    now: number,
  ): pending is PendingEnrollment {
    return (
      !!pending &&
      pending.team === team &&
      pending.name === name &&
      pending.mode === mode &&
      (!pending.grant || pending.grant.expiresAt > now)
    );
  }

  static hosts(pending: PendingEnrollment): readonly string[] {
    return [pending.host, ...pending.earlier];
  }

  static host(pending: PendingEnrollment, remotes: readonly RemoteFleetHost[]): string {
    const known = ComputerEnrollment.hosts(pending);
    const arrived = (connected: boolean) =>
      known.find((id) => remotes.some((remote) => remote.id === id && remote.connected === connected));
    return arrived(true) ?? arrived(false) ?? pending.host;
  }
}

export class ComputerEnrollmentApi {
  async startWorkspaceSetup(
    team: string,
    name: string,
    signal: AbortSignal,
    renew?: string,
  ): Promise<RemoteWorkspaceGrant> {
    return RemoteWorkspaceGrantSchema.parse(
      await this.post(team, '/workspace-enrollments', { name, ...(renew ? { renew } : {}) }, signal),
    );
  }

  async enrollRemote(team: string, name: string, signal: AbortSignal): Promise<RemoteEnrollment> {
    return RemoteEnrollmentSchema.parse(await this.post(team, '/remotes', { name }, signal));
  }

  private post(
    team: string,
    path: string,
    body: { name: string; renew?: string },
    signal: AbortSignal,
  ): Promise<unknown> {
    return CloudHttp.team(team).json(path, { signal, method: 'POST', body }, async (response) => {
      const { status } = response;
      const coded = body.renew ? await CloudHttp.problem(response, ComputerEnrollment.failed) : undefined;
      const refusal = ComputerEnrollment.refusal(coded);
      if (coded && (refusal === ComputerEnrollment.codeUnknown || refusal === ComputerEnrollment.codeUsed))
        return coded;
      const keys = new Map([
        [401, 'cloud.workspace.problems.sessionExpired'],
        [403, 'cloud.workspace.problems.accessChanged'],
        [404, 'cloud.workspace.problems.accessChanged'],
        [503, 'cloud.workspace.setup.connect.tooManyCodes'],
      ]);
      return new CloudRequestError(status, { key: keys.get(status) ?? ComputerEnrollment.failed });
    });
  }
}

export const ComputerEnrollmentStore = signalStore(
  { providedIn: 'root' },
  withState({
    pending: null as PendingEnrollment | null,
    busy: false,
  }),
  withMethods((store) => {
    const api = new ComputerEnrollmentApi();
    let scope = new AbortController();
    let running: Promise<void> | undefined;

    async function enroll(
      team: string,
      name: string,
      mode: ComputerMode,
      earlier: readonly string[],
      signal: AbortSignal,
      renew?: string,
    ): Promise<void> {
      patchState(store, { busy: true });
      try {
        const base = { team, name, mode };
        const pending: PendingEnrollment = ComputerSetup.usesSetupCode(mode)
          ? await api
              .startWorkspaceSetup(team, name, signal, renew)
              .catch((error: unknown) => {
                if (!renew || ComputerEnrollment.refusal(error) !== ComputerEnrollment.codeUnknown) throw error;
                return api.startWorkspaceSetup(team, name, signal);
              })
              .then((grant) => ({ ...base, host: grant.id, earlier: earlier.filter((id) => id !== grant.id), grant }))
          : await api
              .enrollRemote(team, name, signal)
              .then((connector) => ({ ...base, host: connector.id, earlier, connector }));
        if (!signal.aborted) patchState(store, { pending });
      } catch (error) {
        if (signal.aborted || (renew && ComputerEnrollment.refusal(error) === ComputerEnrollment.codeUsed)) return;
        throw new CloudProblem(CloudProblem.of(error, ComputerEnrollment.failed));
      } finally {
        if (!signal.aborted) patchState(store, { busy: false });
      }
    }

    function begin(
      team: string,
      name: string,
      mode: ComputerMode,
      earlier: readonly string[],
      renew?: string,
    ): Promise<void> {
      if (running) return running;
      const current = enroll(team, name, mode, earlier, scope.signal, renew).finally(() => {
        if (running === current) running = undefined;
      });
      running = current;
      return current;
    }

    return {
      start(team: string, name: string, mode: ComputerMode): Promise<void> {
        const pending = store.pending();
        if (!running && ComputerEnrollment.covers(pending, team, name, mode, Date.now())) return Promise.resolve();
        const expired = ComputerEnrollment.covers(pending, team, name, mode, 0) ? pending : null;
        return expired
          ? begin(team, name, mode, ComputerEnrollment.hosts(expired), expired.grant?.id)
          : begin(team, name, mode, []);
      },
      renew(): Promise<void> {
        const pending = store.pending();
        if (!pending) return Promise.resolve();
        return begin(pending.team, pending.name, pending.mode, ComputerEnrollment.hosts(pending), pending.grant?.id);
      },
      dismiss(): void {
        scope.abort();
        scope = new AbortController();
        running = undefined;
        patchState(store, { pending: null, busy: false });
      },
    };
  }),
  withHooks({ onInit: (store) => ConnectionScope.onLeave(() => store.dismiss()) }),
);
