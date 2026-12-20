import { patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';
import { ConnectionScope } from '@pi-kit/remote-access/api';
import { CloudHttp, CloudProblem, CloudRequestError } from '@pi-kit/remote-cloud-http';
import {
  RemoteEnrollmentSchema,
  RemoteNameSchema,
  RemoteTeamIdSchema,
  RemoteWorkspaceGrantSchema,
  type RemoteEnrollment,
  type RemoteFleetHost,
  type RemoteWorkspaceGrant,
} from '@pi-kit/remote-protocol';
import { ComputerSetup, type ComputerMode } from './computer-setup';

/** The part of an enrollment that is not a secret: enough to wait for the same computer again after a reload. Never a code or a key. */
export type EnrollmentTrace = {
  team: string;
  name: string;
  mode: ComputerMode;
  host: string;
  earlier: readonly string[];
};

export type PendingEnrollment = EnrollmentTrace & {
  grant?: RemoteWorkspaceGrant;
  connector?: RemoteEnrollment;
};

export class ComputerEnrollment {
  static readonly failed = 'cloud.workspace.setup.connect.failed';
  static readonly codeUnknown = 'cloud.errors.host.setup-code-unknown';
  static readonly codeUsed = 'cloud.errors.host.setup-code-used';
  /** Where this tab keeps the trace of the enrollment it waits for (`sessionStorage`, so one tab, gone when it closes). */
  static readonly traceKey = 'pi-kit.cloud.enrollment';
  private static readonly earlierLimit = 32;

  static refusal(error: unknown): string {
    const detail = error instanceof CloudProblem ? error.detail : undefined;
    return detail && 'key' in detail ? detail.key : '';
  }

  /** The same choice on the Where step: team, name and mode. Computers are matched by id everywhere else, never by name. */
  static same(
    pending: PendingEnrollment | null,
    team: string,
    name: string,
    mode: ComputerMode,
  ): pending is PendingEnrollment {
    return !!pending && pending.team === team && pending.name === name && pending.mode === mode;
  }

  /** Whether the page still holds something the computer can connect with: a code that has not expired, or a connector key. */
  static live(pending: PendingEnrollment, now: number): boolean {
    return pending.grant ? pending.grant.expiresAt > now : !!pending.connector;
  }

  /** An enrollment taken back after a reload: the computer may still connect with the code it was given, but this page cannot show it. */
  static codeMissing(pending: PendingEnrollment): boolean {
    return !pending.grant && !pending.connector;
  }

  static hosts(pending: EnrollmentTrace): readonly string[] {
    return [pending.host, ...pending.earlier];
  }

  static host(pending: EnrollmentTrace, remotes: readonly RemoteFleetHost[]): string {
    const known = ComputerEnrollment.hosts(pending);
    const arrived = (connected: boolean) =>
      known.find((id) => remotes.some((remote) => remote.id === id && remote.connected === connected));
    return arrived(true) ?? arrived(false) ?? pending.host;
  }

  /**
   * Whether Connect still has to wait for the computer: none of its ids has connected. Without a code on this page there is nothing
   * to retry with, so a computer that arrived and went offline ends the wait too and is shown as the offline computer it is.
   */
  static waiting(pending: PendingEnrollment, remotes: readonly RemoteFleetHost[]): boolean {
    const known = ComputerEnrollment.hosts(pending);
    const arrived = remotes.filter(({ id }) => known.includes(id));
    return ComputerEnrollment.codeMissing(pending) ? !arrived.length : !arrived.some(({ connected }) => connected);
  }

  static trace({ team, name, mode, host, earlier }: PendingEnrollment): EnrollmentTrace {
    return { team, name, mode, host, earlier: earlier.slice(0, ComputerEnrollment.earlierLimit) };
  }

  /** Reads a trace back; anything that is not exactly a team id, a name, a mode and computer ids is dropped. */
  static parseTrace(value: unknown): EnrollmentTrace | null {
    if (!value || typeof value !== 'object') return null;
    const { team, host, earlier, ...rest } = value as Record<string, unknown>;
    const uuid = (id: unknown): id is string => RemoteTeamIdSchema.safeParse(id).success;
    const name = RemoteNameSchema.safeParse(rest['name']);
    const mode = ComputerSetup.modes.find((known) => known === rest['mode']);
    if (!uuid(team) || !uuid(host) || !name.success || !mode) return null;
    if (!Array.isArray(earlier) || earlier.length > ComputerEnrollment.earlierLimit || !earlier.every(uuid))
      return null;
    return { team, name: name.data, mode, host, earlier };
  }
}

export class ComputerEnrollmentApi {
  async startWorkspaceSetup(
    team: string,
    name: string,
    mode: ComputerMode,
    signal: AbortSignal,
    renew?: string,
  ): Promise<RemoteWorkspaceGrant> {
    return RemoteWorkspaceGrantSchema.parse(
      await this.post(team, '/workspace-enrollments', { name, ...(renew ? { renew } : { mode }) }, signal),
    );
  }

  async enrollRemote(team: string, name: string, signal: AbortSignal): Promise<RemoteEnrollment> {
    return RemoteEnrollmentSchema.parse(await this.post(team, '/remotes', { name }, signal));
  }

  private post(
    team: string,
    path: string,
    body: { name: string; renew?: string; mode?: ComputerMode },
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

/** The trace in `sessionStorage`; a private window or blocked site data only means a reload starts over, as before. */
function readTrace(): EnrollmentTrace | null {
  try {
    const raw = sessionStorage.getItem(ComputerEnrollment.traceKey);
    return raw ? ComputerEnrollment.parseTrace(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeTrace(pending: PendingEnrollment | null): void {
  try {
    if (pending) sessionStorage.setItem(ComputerEnrollment.traceKey, JSON.stringify(ComputerEnrollment.trace(pending)));
    else sessionStorage.removeItem(ComputerEnrollment.traceKey);
  } catch {
    return;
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

    function keep(pending: PendingEnrollment | null): void {
      patchState(store, { pending });
      writeTrace(pending);
    }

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
              .startWorkspaceSetup(team, name, mode, signal, renew)
              .catch((error: unknown) => {
                if (!renew || ComputerEnrollment.refusal(error) !== ComputerEnrollment.codeUnknown) throw error;
                return api.startWorkspaceSetup(team, name, mode, signal);
              })
              .then((grant) => ({ ...base, host: grant.id, earlier: earlier.filter((id) => id !== grant.id), grant }))
          : await api
              .enrollRemote(team, name, signal)
              .then((connector) => ({ ...base, host: connector.id, earlier, connector }));
        if (!signal.aborted) keep(pending);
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
      /** Only renewals of the same setup may follow earlier ids. Changing the computer starts a separate enrollment. */
      start(team: string, name: string, mode: ComputerMode): Promise<void> {
        const pending = store.pending();
        const same = ComputerEnrollment.same(pending, team, name, mode) ? pending : null;
        if (!running && same && ComputerEnrollment.live(same, Date.now())) return Promise.resolve();
        const earlier = same && ComputerSetup.usesSetupCode(mode) ? ComputerEnrollment.hosts(same) : [];
        return begin(team, name, mode, earlier, same?.host);
      },
      renew(): Promise<void> {
        const pending = store.pending();
        if (!pending) return Promise.resolve();
        return begin(pending.team, pending.name, pending.mode, ComputerEnrollment.hosts(pending), pending.host);
      },
      /**
       * Takes the enrollment this tab waited for back after a reload, when the trace names the same team and the computer id of the
       * address (its current id or an earlier one). The code or key is gone; the id is not, so the page can wait for the computer
       * that connects with the code it was given, and `renew` asks for a new code for that same id.
       */
      resume(team: string, host: string): PendingEnrollment | null {
        if (store.pending() || running) return null;
        const trace = readTrace();
        if (!trace || trace.team !== team || !ComputerEnrollment.hosts(trace).includes(host)) return null;
        const pending: PendingEnrollment = { ...trace };
        keep(pending);
        return pending;
      },
      dismiss(): void {
        scope.abort();
        scope = new AbortController();
        running = undefined;
        patchState(store, { busy: false });
        keep(null);
      },
    };
  }),
  withHooks({ onInit: (store) => ConnectionScope.onLeave(() => store.dismiss()) }),
);
