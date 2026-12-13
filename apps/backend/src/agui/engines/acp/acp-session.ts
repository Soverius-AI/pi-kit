import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type NewSessionResponse,
  type PromptResponse,
  type LoadSessionResponse,
  type ResumeSessionResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
} from '@agentclientprotocol/sdk/unstable';
import { type BaseEvent, EventType, type RunAgentInput } from '@ag-ui/core';
import { interruptFinished, type PendingDialog } from '@pi-kit/pi-adapter';
import type { AcpProvider, HarnessOption } from '@pi-kit/protocol';
import { AcpEvents } from './acp-events';

/** Give even an ambiguous native name such as "Once" an explicit decision and scope. */
export function permissionChoices(options: RequestPermissionRequest['options']): Map<string, string> {
  const choices = new Map<string, string>();
  for (const { name, optionId, kind } of options) {
    const allow = kind === 'allow_once' || kind === 'allow_always';
    const always = kind === 'allow_always' || kind === 'reject_always';
    const action = allow ? 'Allow' : 'Deny';
    const label = always ? `Always ${action.toLowerCase()}` : `${action} once`;
    const detail = name.trim();
    const normalized = detail.toLowerCase().replace(/\breject\b/g, 'deny');
    const generic = [
      '',
      always ? 'always' : 'once',
      action.toLowerCase(),
      label.toLowerCase(),
      kind.replace('_', ' ').replace('reject', 'deny'),
    ];
    const base = generic.includes(normalized) ? label : `${label} · ${detail}`;
    let key = base;
    for (let n = 2; choices.has(key); n++) key = `${base} #${n}`;
    choices.set(key, optionId);
  }
  return choices;
}

/** Resolve only host installations. Never search arbitrary PATH entries or accept launch details from a client. */
export function acpExecutable(provider: AcpProvider, cwd?: string): string | undefined {
  const name = provider.executable + (process.platform === 'win32' ? '.exe' : '');
  const override = process.env[provider.pathVariable];
  const home = homedir();
  const nvm = join(home, '.nvm', 'versions', 'node');
  const bins = [
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    ...(process.env['PATH'] ?? '')
      .split(delimiter)
      .filter((dir) => /^v[0-9.]+[/\\]bin$/.test(relative(nvm, dir)) && isAbsolute(dir)),
  ];
  for (const candidate of override ? [override] : bins.map((bin) => join(bin, name))) {
    if (!isAbsolute(candidate)) continue;
    try {
      const file = realpathSync(candidate);
      if (cwd) {
        const path = relative(realpathSync(cwd), file);
        if (!path.startsWith('..' + sep) && !isAbsolute(path)) continue;
      }
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      /* Try the next host installation. */
    }
  }
  return undefined;
}

function launch(provider: AcpProvider, cwd: string) {
  const file = acpExecutable(provider, cwd);
  if (!file)
    throw new Error(
      `Install ${provider.executable} for ${provider.name}, or set ${provider.pathVariable} to its absolute executable path.`,
    );
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'HOME',
    'USER',
    'PATH',
    'SHELL',
    'LANG',
    'TMPDIR',
    'TMP',
    'TEMP',
    'SystemRoot',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
  ])
    if (process.env[key]) env[key] = process.env[key];
  return spawn(file, [...provider.args], {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
}

type Permission = {
  dialog: PendingDialog;
  choices: Map<string, string>;
  resolve: (response: RequestPermissionResponse) => void;
};

const cancelled = { outcome: { outcome: 'cancelled' } } as const;
const setupTimeout = () => ({ cancellationSignal: AbortSignal.timeout(20_000), stopWaitingOnCancel: true });

/** One child and one native session per thread. An interrupt detaches the observer, never the prompt. */
export class AcpSession {
  private readonly child;
  private readonly connection;
  private sessionId?: string;
  private events?: AcpEvents;
  private turn?: Promise<void>;
  private suspended?: string;
  private run?: { id: string; send: (event: BaseEvent) => void };
  private readonly buffered: BaseEvent[] = [];
  private readonly pending: Permission[] = [];
  private stopped = false;
  private modes?: NewSessionResponse['modes'];
  private config: SessionConfigOption[] = [];

  constructor(
    readonly threadId: string,
    readonly cwd: string,
    private readonly provider: AcpProvider,
    private readonly disconnected: () => void,
  ) {
    this.child = launch(provider, cwd);
    this.connection = client()
      .onNotification('session/update', ({ params }) => {
        if (params.sessionId === this.sessionId) this.update(params.update);
      })
      .onRequest('session/request_permission', ({ params }) => this.permission(params))
      .connect(
        ndJsonStream(Writable.toWeb(this.child.stdin), Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>),
      );
    this.child.once('error', (error) => this.connection.close(error));
    this.child.stdin.on('error', (error) => this.connection.close(error));
    void this.connection.closed.then(() => {
      this.cancelPermissions();
      this.child.kill();
      disconnected();
    });
  }

  get busy(): boolean {
    return !!this.turn && !this.pending.length;
  }

  get suspendedRunId(): string | undefined {
    return this.suspended;
  }

  get dialogs(): PendingDialog[] {
    return this.pending.map(({ dialog }) => dialog);
  }

  get options(): HarnessOption[] {
    const choices = this.config.flatMap((option): HarnessOption[] => {
      if (option.type !== 'select' || !['model', 'mode', 'thought_level'].includes(option.category ?? option.id))
        return [];
      const values = option.options.flatMap((item) => ('value' in item ? [item] : item.options));
      return [
        {
          id: option.id,
          name: option.name,
          current: option.currentValue,
          choices: values.map(({ value, name }) => ({ id: value, name })),
        },
      ];
    });
    if (this.modes && !this.config.some((o) => o.category === 'mode' || o.id === 'mode'))
      choices.push({
        id: 'mode',
        name: 'Mode',
        current: this.modes.currentModeId,
        choices: this.modes.availableModes.map(({ id, name }) => ({ id, name })),
      });
    return choices;
  }

  async open(existing: string | null): Promise<string> {
    const { agent } = this.connection;
    const init = await agent.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'pi-kit', version: process.env['PI_KIT_VERSION'] ?? 'dev' },
      },
      setupTimeout(),
    );
    if (init.protocolVersion !== PROTOCOL_VERSION) throw new Error('Incompatible ACP protocol version.');
    const params = { cwd: this.cwd, mcpServers: [] };
    const capabilities = init.agentCapabilities;
    // Do not install the id until load finishes. Its history notifications would duplicate the durable AG-UI log.
    if (existing) {
      const request = { ...params, sessionId: existing };
      const loaded = capabilities?.sessionCapabilities?.resume
        ? await agent.request<ResumeSessionResponse>('session/resume', request, setupTimeout())
        : capabilities?.loadSession
          ? await agent.request<LoadSessionResponse>('session/load', request, setupTimeout())
          : undefined;
      if (!loaded) throw new Error('This agent cannot restore its session.');
      this.config = loaded.configOptions ?? [];
      this.modes = loaded.modes;
      return (this.sessionId = existing);
    }
    const created = await agent.request<NewSessionResponse>('session/new', params, setupTimeout());
    this.config = created.configOptions ?? [];
    this.modes = created.modes;
    return (this.sessionId = created.sessionId);
  }

  async configure(changes: Record<string, string>, signal: AbortSignal): Promise<void> {
    const sessionId = this.sessionId;
    if (!sessionId) throw new Error('The session is not ready.');
    for (const [configId, value] of Object.entries(changes)) {
      signal.throwIfAborted();
      const option = this.options.find((item) => item.id === configId);
      if (!option?.choices.some((item) => item.id === value)) throw new Error('Unsupported agent setting.');
      if (option.current === value) continue;
      if (configId === 'mode' && !this.config.some((item) => item.id === configId)) {
        await this.connection.agent.request('session/set_mode', { sessionId, modeId: value }, setupTimeout());
        if (this.modes) this.modes.currentModeId = value;
      } else {
        const result = await this.connection.agent.request(
          'session/set_config_option',
          { sessionId, configId, value },
          setupTimeout(),
        );
        this.config = result.configOptions;
      }
    }
  }

  private update(update: SessionUpdate): void {
    if (update.sessionUpdate === 'config_option_update') this.config = update.configOptions;
    if (update.sessionUpdate === 'current_mode_update' && this.modes) this.modes.currentModeId = update.currentModeId;
    this.events?.update(update);
  }

  private permission(
    request: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> | RequestPermissionResponse {
    if (request.sessionId !== this.sessionId || !this.events || this.stopped || !request.options.length)
      return cancelled;
    const toolCallId = this.events.tool(request.toolCall);
    const choices = permissionChoices(request.options);
    const dialog: PendingDialog = {
      id: randomUUID(),
      request: {
        method: 'select',
        title: request.toolCall.title || `${this.provider.name} requests permission`,
        toolCallId,
        options: [...choices.keys()],
        agent: this.provider.name,
      },
    };
    return new Promise((resolve) => {
      this.pending.push({ dialog, choices, resolve });
      this.interrupt();
    });
  }

  private interrupt(): void {
    if (!this.run) return;
    this.events?.closeText();
    this.suspended = this.run.id;
    this.run.send(interruptFinished(this.threadId, this.run.id, this.dialogs));
    this.run = undefined;
  }

  private permissionsFor(input: RunAgentInput) {
    const answers = input.resume ?? [];
    if (!answers.length || new Set(answers.map((entry) => entry.interruptId)).size !== answers.length) return;
    const validated = answers.map((entry) => {
      const permission = this.pending.find((p) => p.dialog.id === entry.interruptId);
      const value = (entry.payload as { value?: string } | undefined)?.value;
      const optionId = entry.status === 'resolved' && value && permission?.choices.get(value);
      if (!permission || (entry.status !== 'cancelled' && (entry.status !== 'resolved' || !optionId))) return;
      return { permission, optionId };
    });
    return validated.every((entry) => !!entry) ? validated : undefined;
  }

  canResume(input: RunAgentInput): boolean {
    return !!this.permissionsFor(input);
  }

  resume(input: RunAgentInput, send: (event: BaseEvent) => void): void {
    this.suspended = undefined;
    this.run = { id: input.runId, send };
    for (const event of this.buffered.splice(0)) send(event);
    const validated = this.permissionsFor(input);
    if (validated) {
      for (const { permission, optionId } of validated) {
        this.pending.splice(this.pending.indexOf(permission), 1);
        permission.resolve(optionId ? { outcome: { outcome: 'selected', optionId } } : cancelled);
      }
    }
    if (this.pending.length) this.interrupt();
  }

  prompt(runId: string, text: string, send: (event: BaseEvent) => void, accepted?: () => Promise<void>): Promise<void> {
    if (!this.sessionId || this.connection.signal.aborted || this.turn)
      throw new Error('The session is unavailable or busy.');
    const response = this.connection.agent.request('session/prompt', {
      sessionId: this.sessionId,
      prompt: [{ type: 'text', text }],
    });
    this.run = { id: runId, send };
    this.stopped = false;
    this.events = new AcpEvents((event) => (this.run ? this.run.send(event) : this.buffered.push(event)));
    this.turn = this.finishPrompt(response, accepted);
    return this.turn;
  }

  private async finishPrompt(response: Promise<PromptResponse>, accepted?: () => Promise<void>): Promise<void> {
    let failure: unknown;
    try {
      const { stopReason } = await response;
      if (stopReason === 'cancelled') this.stopped = true;
      else if (stopReason !== 'end_turn') failure = new Error(`${this.provider.name} stopped (${stopReason}).`);
      else if (!this.stopped) await accepted?.();
    } catch (error) {
      failure = error;
    }
    this.events?.finish();
    this.turn = undefined;
    this.events = undefined;
    this.cancelPermissions();
    const run = this.run;
    this.run = undefined;
    this.buffered.length = 0;
    if (!run) return;
    run.send(
      failure && !this.stopped
        ? ({
            type: EventType.RUN_ERROR,
            message: failure instanceof Error ? failure.message : `${this.provider.name} disconnected.`,
          } as BaseEvent)
        : ({
            type: EventType.RUN_FINISHED,
            threadId: this.threadId,
            runId: run.id,
            outcome: { type: this.stopped ? 'cancelled' : 'success' },
            result: { aborted: this.stopped },
          } as BaseEvent),
    );
  }

  private cancelPermissions(): void {
    this.suspended = undefined;
    for (const { resolve } of this.pending.splice(0)) resolve(cancelled);
  }

  async stop(): Promise<void> {
    // A snapshot or trust check can be in progress while the previous session is idle.
    // Only tear down a child that hasn't finished opening yet.
    if (!this.sessionId) return this.close();
    const turn = this.turn;
    if (!turn || this.stopped) return turn;
    this.stopped = true;
    this.cancelPermissions();
    const timeout = setTimeout(() => this.close(), 1500).unref();
    try {
      void this.connection.agent.notify('session/cancel', { sessionId: this.sessionId }).catch(() => {
        if (this.turn === turn) this.close();
      });
      // Only the session/prompt response releases the agent for the next turn.
      await turn;
    } finally {
      clearTimeout(timeout);
    }
  }

  close(): void {
    this.cancelPermissions();
    this.connection.close();
    this.child.kill();
    setTimeout(() => {
      if (this.child.exitCode === null && !this.child.signalCode) this.child.kill('SIGKILL');
    }, 1500).unref();
  }
}
