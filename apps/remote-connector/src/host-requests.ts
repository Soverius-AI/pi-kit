import type {
  RemoteCommand,
  RemoteHostRequest,
  RemoteHostResult,
  RemoteTeamPolicy,
  RemoteTransferCommand,
  RemoteWorkspaceCommand,
  RemoteWorkspaceSettingsCommand,
  WorkspaceCloneCommand,
} from '@pi-kit/remote-protocol';
import type { HostCommands } from './host-commands';
import type { SessionActivity } from './session-activity';
import type { SessionTransfer } from './session-transfer';
import type { WorkspaceConnector } from './workspace';

type Requests = { [R in RemoteHostRequest as R['type']]: R };
type Route<R> = (request: R, policy?: RemoteTeamPolicy, meter?: true) => Promise<RemoteHostResult>;
type Routes = { [T in keyof Requests]: Route<Requests[T]> };

export class HostRequests {
  static readonly maxPending = 16;
  private readonly command: Route<RemoteCommand> = (request, policy, meter) =>
    this.commands.run(request, policy, meter);
  private readonly report: Route<Requests['sessionActivity']> = (request) => this.activity.read(request.days);
  private readonly setUp: Route<RemoteWorkspaceCommand | WorkspaceCloneCommand | RemoteWorkspaceSettingsCommand> = (
    request,
    policy,
  ) =>
    this.workspace && this.canControl
      ? this.workspace.execute(request, policy)
      : Promise.resolve({ status: 'rejected', message: 'Workspace session setup is unavailable on this host.' });
  private readonly move: Route<RemoteTransferCommand> = (request) =>
    this.transfer && this.canControl
      ? this.transfer.execute(request)
      : Promise.resolve({ status: 'rejected', message: 'This host does not allow session transfers.' });
  private readonly routes: Routes = {
    transcript: this.command,
    models: this.command,
    branches: this.command,
    setModel: this.command,
    archive: this.command,
    switchBranch: this.command,
    prompt: this.command,
    stop: this.command,
    answer: this.command,
    sessionActivity: this.report,
    workspaceSettings: this.setUp,
    workspaceAddProject: this.setUp,
    workspaceCheck: this.setUp,
    workspaceCreate: this.setUp,
    workspaceClone: this.setUp,
    workspaceCloneStatus: this.setUp,
    transferInspect: this.move,
    transferCheckout: this.move,
    transferRead: this.move,
    transferImport: this.move,
  };

  constructor(
    private readonly commands: HostCommands,
    private readonly activity: SessionActivity,
    private readonly canControl: boolean,
    private readonly transfer?: SessionTransfer,
    private readonly workspace?: WorkspaceConnector,
  ) {}

  route(request: RemoteHostRequest, policy?: RemoteTeamPolicy, meter?: true): Promise<RemoteHostResult> {
    return this.dispatch(request.type, request, policy, meter);
  }

  private dispatch<T extends keyof Requests>(
    type: T,
    request: Requests[T],
    policy?: RemoteTeamPolicy,
    meter?: true,
  ): Promise<RemoteHostResult> {
    return this.routes[type](request, policy, meter);
  }
}
