import { latestBranchEntry, siblingTurns, type ModelList } from '@pi-kit/protocol';
import type {
  HostRefusalCode,
  RemoteBranches,
  RemoteCommand,
  RemoteCommandResult,
  RemoteTeamPolicy,
} from '@pi-kit/remote-protocol';
import { BackendClient } from './backend-client';
import { BackendHydrationSchema, localEngineOf, type BackendThread } from './backend-schemas';
import type { ChatFollow } from './chat-follow';
import { CommandReplay, type CommandOutcome, type ReviseResult } from './command-replay';
import { ConnectorLog } from './connector-log';
import { HostRefusal } from './host-refusal';
import type { MeteredRun } from './metered-run';
import { RunAcceptance } from './run-acceptance';
import { TranscriptProjection } from './transcript-projection';

type Commands = { [C in RemoteCommand as C['type']]: C };
/** Only a metered command gets `revise`. Its run is followed past the response, so a late decision can correct it. */
type Handlers = {
  [T in keyof Commands]: (
    command: Commands[T],
    signal: AbortSignal,
    policy?: RemoteTeamPolicy,
    revise?: ReviseResult,
  ) => Promise<RemoteCommandResult>;
};

export class HostCommands {
  static readonly maxModels = 1000;
  static readonly maxBranches = 60;
  static readonly failure = 'The host could not perform the operation.';
  static readonly policyRequired = 'This computer runs Cloud prompts only under the team policy.';
  /** Prompts, model changes and branch switches belong to Pi; even a stale client must not drive a local engine. */
  static readonly localEngine =
    'This session runs a local ACP agent. Continue it in the desktop app. In Cloud you can read, stop or archive it and answer its approvals.';
  private readonly replay = new CommandReplay();
  private readonly log = new ConnectorLog('command');
  private readonly handlers: Handlers = {
    transcript: (command, signal) => this.transcript(command, signal),
    models: (command, signal, policy) => this.models(command, signal, policy),
    branches: async (command, signal) => ({
      status: 'branches',
      branches: await this.branches(command.threadId, signal),
    }),
    setModel: (command, signal, policy) => this.setModel(command, signal, policy),
    archive: (command, signal) => this.archive(command, signal),
    switchBranch: (command, signal) => this.switchBranch(command, signal),
    prompt: (command, signal, policy, revise) => this.prompt(command, signal, policy, revise),
    stop: (command, signal) => this.stop(command, signal),
    answer: (command, signal, _policy, revise) => this.answer(command, signal, revise),
  };

  constructor(
    private readonly backend: BackendClient,
    private readonly controls: boolean,
    private readonly chat: ChatFollow,
    private readonly metered?: MeteredRun,
  ) {}

  private static rejected(message: string, code?: HostRefusalCode): RemoteCommandResult {
    return { status: 'rejected', message, code };
  }

  private static busy(thread: BackendThread): boolean {
    return thread.state.activity !== 'idle' || !!thread.state.dialog;
  }

  run(command: RemoteCommand, policy?: RemoteTeamPolicy, meter?: true): Promise<RemoteCommandResult> {
    const perform = (revise?: ReviseResult): Promise<CommandOutcome> =>
      this.dispatch(command.type, command, policy, meter && revise).then(
        (result) => ({ result, settled: true }),
        (error: unknown) => {
          if (error instanceof HostRefusal)
            return { result: HostCommands.rejected(error.message, error.code), settled: !error.transient };
          this.log.problem(error);
          return { result: HostCommands.rejected(HostCommands.failure), settled: false };
        },
      );
    return 'operationId' in command ? this.replay.run(command, perform) : perform().then(({ result }) => result);
  }

  private async dispatch<T extends keyof Commands>(
    type: T,
    command: Commands[T],
    policy?: RemoteTeamPolicy,
    revise?: ReviseResult,
  ): Promise<RemoteCommandResult> {
    return this.handlers[type](command, AbortSignal.timeout(BackendClient.commandTimeoutMs), policy, revise);
  }

  private async delivered<T>(write: Promise<T>): Promise<T> {
    try {
      return await write;
    } catch (error) {
      if (error instanceof HostRefusal) throw error;
      this.log.problem(error);
      throw new HostRefusal(HostCommands.failure);
    }
  }

  private async controlled(
    threadId: string,
    signal: AbortSignal,
    act: (thread: BackendThread) => Promise<RemoteCommandResult> | RemoteCommandResult,
  ): Promise<RemoteCommandResult> {
    const thread = await this.backend.thread(threadId, signal);
    return this.controls ? act(thread) : HostCommands.rejected('Remote commands are disabled on this host.');
  }

  private async transcript(command: Commands['transcript'], signal: AbortSignal): Promise<RemoteCommandResult> {
    const thread = await this.backend.thread(command.threadId, signal);
    let transcript = TranscriptProjection.of(thread, { messages: [] }, false);
    await this.backend.connect(command.threadId, signal, (event) => {
      if (event.type === 'RUN_ERROR') throw new HostRefusal('The host could not read this transcript.');
      if (event.name !== 'pi.thread.hydrate') return false;
      transcript = TranscriptProjection.of(thread, BackendHydrationSchema.parse(event.value), false);
      return true;
    });
    return { status: 'transcript', transcript };
  }

  private async models(
    command: Commands['models' | 'setModel'],
    signal: AbortSignal,
    policy?: RemoteTeamPolicy,
  ): Promise<RemoteCommandResult> {
    let catalog: ModelList;
    if (policy && this.backend.enrolled) {
      catalog = await this.backend.cloudModels(policy, command, signal);
    } else {
      if (command.type === 'setModel')
        await this.backend.setModel(command.threadId, command.provider, command.modelId, signal);
      catalog = await this.backend.models(command.threadId, signal);
    }
    const local = new Set(catalog.providers.filter(({ kind }) => kind === 'local').map(({ id }) => id));
    const authorized = (provider: string) =>
      !policy || !Object.keys(policy.keys).length || Object.hasOwn(policy.keys, provider) || local.has(provider);
    return {
      status: 'models',
      catalog: {
        ...catalog,
        models: catalog.models.filter((model) => authorized(model.provider)).slice(0, HostCommands.maxModels),
        providers: catalog.providers
          .filter((provider) => authorized(provider.id))
          .map(({ address: _, ...provider }) => provider),
        pinned: catalog.pinned.filter((model) => authorized(model.provider)).slice(0, HostCommands.maxModels),
        current: catalog.current && authorized(catalog.current.provider) ? catalog.current : null,
        defaults: {},
      },
    };
  }

  private setModel(
    command: Commands['setModel'],
    signal: AbortSignal,
    policy?: RemoteTeamPolicy,
  ): Promise<RemoteCommandResult> {
    return this.controlled(command.threadId, signal, (thread) =>
      localEngineOf(thread.harness)
        ? HostCommands.rejected(HostCommands.localEngine)
        : HostCommands.busy(thread)
          ? HostCommands.rejected('Stop the run or answer the pending request first.')
          : this.delivered(this.models(command, signal, policy)),
    );
  }

  private async branches(threadId: string, signal: AbortSignal): Promise<RemoteBranches> {
    const { rows } = await this.backend.tree(threadId, signal);
    const siblings = siblingTurns(rows);
    return rows
      .flatMap((row) => (row.onActivePath && row.kind === 'turn' && row.turn ? [{ id: row.id, turn: row.turn }] : []))
      .slice(-HostCommands.maxBranches)
      .map(({ id, turn }) => {
        const branch = siblings.get(id);
        const previous = branch?.siblings[branch.index - 1];
        const next = branch?.siblings[branch.index + 1];
        return {
          id,
          turn,
          index: branch?.index ?? 0,
          count: branch?.count ?? 1,
          ...(previous ? { previous: latestBranchEntry(rows, previous).endId ?? undefined } : {}),
          ...(next ? { next: latestBranchEntry(rows, next).endId ?? undefined } : {}),
        };
      });
  }

  private switchBranch(command: Commands['switchBranch'], signal: AbortSignal): Promise<RemoteCommandResult> {
    return this.controlled(command.threadId, signal, async (thread) => {
      if (localEngineOf(thread.harness)) return HostCommands.rejected(HostCommands.localEngine);
      if (HostCommands.busy(thread)) return HostCommands.rejected('Stop the run or answer the pending request first.');
      const branches = await this.branches(command.threadId, signal);
      if (!branches.some(({ previous, next }) => previous === command.target || next === command.target))
        return HostCommands.rejected('This branch has changed. Refresh the session and try again.');
      if (await this.delivered(this.backend.navigate(command.threadId, command.target, signal)))
        return HostCommands.rejected('The host cancelled the branch switch.');
      this.chat.changed(command.threadId);
      return { status: 'accepted' };
    });
  }

  private archive(command: Commands['archive'], signal: AbortSignal): Promise<RemoteCommandResult> {
    return this.controlled(command.threadId, signal, async (thread) => {
      if (command.archived && HostCommands.busy(thread))
        return HostCommands.rejected('Finish the active run before archiving this session.');
      await this.delivered(this.backend.setArchived(command.threadId, command.archived, signal));
      return { status: 'accepted' };
    });
  }

  private stop(command: Commands['stop'], signal: AbortSignal): Promise<RemoteCommandResult> {
    return this.controlled(command.threadId, signal, async (thread) => {
      if (command.runId && command.runId !== thread.state.run)
        return HostCommands.rejected('That run is no longer active.');
      await this.backend.stop(command.threadId, command.runId, signal);
      return { status: 'accepted' };
    });
  }

  private answer(
    command: Commands['answer'],
    signal: AbortSignal,
    revise?: ReviseResult,
  ): Promise<RemoteCommandResult> {
    return this.controlled(command.threadId, signal, (thread) => {
      if (command.interruptId !== thread.state.dialog?.id)
        return HostCommands.rejected('This approval has already been answered or dismissed.');
      const input = BackendClient.runInput(command.threadId, command.operationId);
      const resume = [{ interruptId: command.interruptId, status: 'resolved', payload: command.answer }];
      return this.start(command, { ...input, resume }, signal, revise);
    });
  }

  private prompt(
    command: Commands['prompt'],
    signal: AbortSignal,
    policy?: RemoteTeamPolicy,
    revise?: ReviseResult,
  ): Promise<RemoteCommandResult> {
    return this.controlled(command.threadId, signal, (thread) => {
      if (
        localEngineOf(thread.harness) &&
        !(
          this.backend.enrolled &&
          policy?.acpAllowed &&
          thread.cloudAcp &&
          !command.branchFrom &&
          !command.images?.length
        )
      )
        return HostCommands.rejected(HostCommands.localEngine);
      if (thread.state.activity === 'running' || thread.state.dialog)
        return HostCommands.rejected('This thread is already working or waiting for an answer.');
      if (this.backend.enrolled && !policy)
        return HostCommands.rejected(HostCommands.policyRequired, 'host.run-policy-refused');
      const input = BackendClient.runInput(command.threadId, command.operationId);
      input.messages = [
        {
          id: command.operationId,
          role: 'user',
          content: command.images?.length
            ? [
                { type: 'text', text: command.text },
                ...command.images.map(({ mimeType, data }) => ({
                  type: 'image' as const,
                  source: { type: 'data' as const, mimeType, value: data },
                })),
              ]
            : command.text,
        },
      ];
      if (command.branchFrom) input.forwardedProps = { piKitBranchFrom: command.branchFrom };
      return this.start(command, { ...input, ...(policy ? { piKitRemoteTeamPolicy: policy } : {}) }, signal, revise);
    });
  }

  private async start(
    command: Commands['prompt' | 'answer'],
    body: unknown,
    signal: AbortSignal,
    revise?: ReviseResult,
  ): Promise<RemoteCommandResult> {
    // A prompt's message carries the operation ID.
    const acceptance =
      command.type === 'prompt' ? new RunAcceptance(command.operationId, !!command.branchFrom) : new RunAcceptance();
    if (revise && this.backend.enrolled && this.metered)
      return this.delivered(this.metered.start(command.threadId, command.operationId, body, acceptance, revise));
    return this.delivered(
      this.backend
        .run(body, signal, (event) => acceptance.observe(event))
        .then(
          () => acceptance.result(),
          // The signal aborts only when the response is due.
          (error) => acceptance.interrupted(error, signal.aborted),
        ),
    );
  }
}
