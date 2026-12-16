import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { RemoteOverview, RemoteTeamRole, WorkspaceSettingsInput } from '@pi-kit/remote-protocol';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CloudProblem } from '../app/cloud-problem';
import type { HostConnectionsService } from '../hosts/host-connections.service';
import type { RemotePrincipalService } from '../identity/remote-principal.service';
import type { TeamAccess } from '../teams/team-access.service';
import type { TeamAudit } from '../teams/team-audit.service';
import type { TeamPolicyService } from '../teams/team-policy.service';
import { AuthorizedDispatch } from './authorized-dispatch.service';
import { HostConfigurationService } from './host-configuration.service';

class Configuration {
  static readonly policy = { requiredSkills: [], keys: { anthropic: 'team-key' } };
  static readonly status = {
    kind: 'localRuntime',
    engine: { llamaSwap: true, llamaServer: true },
    unsupported: {},
    managed: { state: 'stopped', listen: '127.0.0.1:8080', canStart: true },
  };
  static readonly endpoints: WorkspaceSettingsInput[] = [
    { action: 'endpointRead', provider: 'custom-openai-' + 'a'.repeat(32) },
    {
      action: 'endpointSave',
      endpoint: { name: 'Acme', baseUrl: 'https://acme.test/v1', models: ['one'], apiKey: 'secret' },
    },
    { action: 'endpointRemove', provider: 'custom-openai-' + 'a'.repeat(32) },
  ];
  static readonly local: WorkspaceSettingsInput[] = [
    { action: 'localServerTest', baseUrl: 'http://127.0.0.1:8080' },
    { action: 'localServerSave', baseUrl: 'http://127.0.0.1:8080', models: ['qwen'] },
    { action: 'localRuntimeStatus' },
    { action: 'localRuntimeHardware' },
    { action: 'localRuntimeModels' },
    { action: 'localRuntimeCatalog', query: 'qwen' },
    { action: 'localRuntimeInstall', tools: ['llama-swap'] },
    { action: 'localRuntimeDownload', selection: 'c'.repeat(64), accept: true },
    { action: 'localRuntimeRetry' },
    { action: 'localRuntimeDismiss' },
    { action: 'localRuntimeCancel' },
    { action: 'localRuntimeStart' },
    { action: 'localRuntimeStop' },
    { action: 'localRuntimeRemoveModel', modelId: 'd'.repeat(64), accept: true },
  ];

  readonly host = randomUUID();
  readonly team = randomUUID();
  readonly audited: string[] = [];
  readonly dispatched: unknown[][] = [];
  readonly policies: string[] = [];
  overview = {
    state: 'online',
    threads: [],
    canControl: true,
    workspace: { projects: [], canConfigure: true, canSetUpLocalModels: true },
  } as RemoteOverview;
  reply: unknown = { status: 'workspaceSettings', result: Configuration.status };
  readonly service: HostConfigurationService;

  constructor(role: RemoteTeamRole = 'owner') {
    const session = {
      mode: 'mobile',
      principal: { subject: 'member', canAccessTeams: true },
      expiresAt: Date.now() + 60_000,
      revoked: new AbortController(),
    };
    const connections = {
      snapshot: () => this.overview,
      dispatch: async (...args: unknown[]) => {
        this.dispatched.push(args);
        return this.reply;
      },
    } as unknown as HostConnectionsService;
    this.service = new HostConfigurationService(
      new AuthorizedDispatch(
        {
          teamsEnabled: true,
          requireSession: () => session,
          checkWriteOrigin: () => undefined,
        } as unknown as RemotePrincipalService,
        {
          hostAccess: async () => ({ id: this.host, teamId: this.team, name: 'workspace', role }),
        } as unknown as TeamAccess,
        {
          record: async (_team: string, _actor: string, action: string) => {
            this.audited.push(action);
          },
        } as unknown as TeamAudit,
        connections,
      ),
      connections,
      {
        get: async (team: string) => {
          this.policies.push(team);
          return Configuration.policy;
        },
      } as unknown as TeamPolicyService,
    );
  }

  execute(input: WorkspaceSettingsInput) {
    return this.service.execute(this.host, {}, input);
  }

  async refusal(input: WorkspaceSettingsInput) {
    const problem = await this.execute(input).catch((error: unknown) => error);
    return problem instanceof ConflictException || problem instanceof ForbiddenException
      ? { code: CloudProblem.codeOf(problem), message: problem.message }
      : problem;
  }
}

describe('HostConfigurationService with local models', () => {
  it('audits only endpoint writes, leaving their data and credentials out of audit records', async () => {
    const configuration = new Configuration();
    for (const input of Configuration.endpoints) await configuration.execute(input);
    expect(configuration.audited).toEqual([
      'workspace.configuration.endpointSave',
      'workspace.configuration.endpointRemove',
    ]);
  });

  it.each([...Configuration.endpoints, ...Configuration.local])(
    'forwards $action from the owner as a workspace setting',
    async (input) => {
      const configuration = new Configuration();
      await expect(configuration.execute(input)).resolves.toEqual(Configuration.status);
      expect(configuration.dispatched).toEqual([
        [
          configuration.host,
          { type: 'workspaceSettings', scope: expect.stringMatching(/^[a-f0-9]{64}$/), input },
          undefined,
        ],
      ]);
      expect(configuration.policies).toEqual([]);
    },
  );

  it.each(
    [...Configuration.endpoints, ...Configuration.local].flatMap((input) =>
      (['operator', 'viewer'] as const).map((role) => ({ role, input, action: input.action })),
    ),
  )('refuses $action from the $role', async ({ role, input }) => {
    const configuration = new Configuration(role);
    await expect(configuration.refusal(input)).resolves.toEqual({
      code: 'host.configuration-owner-required',
      message: 'Only the team owner can configure this workspace.',
    });
    expect(configuration.dispatched).toEqual([]);
    expect(configuration.audited).toEqual([]);
  });

  it('refuses local-model setup on a computer that does not allow control', async () => {
    const configuration = new Configuration();
    configuration.overview = { ...configuration.overview, canControl: false } as RemoteOverview;
    await expect(configuration.refusal({ action: 'localRuntimeStatus' })).resolves.toEqual({
      code: 'host.configuration-unsupported',
      message: 'Connect a compatible workspace with remote control enabled.',
    });
    expect(configuration.dispatched).toEqual([]);
  });

  it('asks for an update on a computer that cannot set up local models yet, and keeps its other settings', async () => {
    const configuration = new Configuration();
    configuration.overview = {
      state: 'online',
      threads: [],
      canControl: true,
      workspace: { projects: [], canConfigure: true },
    };
    await expect(configuration.refusal({ action: 'localRuntimeStatus' })).resolves.toEqual({
      code: 'host.local-models-unsupported',
      message: 'Update pi-kit on this computer to set up local models.',
    });
    expect(configuration.dispatched).toEqual([]);
    configuration.reply = { status: 'workspaceSettings', result: { kind: 'ok' } };
    await expect(configuration.execute({ action: 'signOut', provider: 'openai' })).resolves.toEqual({ kind: 'ok' });
  });

  it('audits the operations that change the computer and not the reads', async () => {
    const configuration = new Configuration();
    for (const input of Configuration.local) await configuration.execute(input);
    expect(configuration.audited).toEqual([
      'workspace.configuration.localServerSave',
      'workspace.configuration.localRuntimeInstall',
      'workspace.configuration.localRuntimeDownload',
      'workspace.configuration.localRuntimeRetry',
      'workspace.configuration.localRuntimeStart',
      'workspace.configuration.localRuntimeStop',
      'workspace.configuration.localRuntimeRemoveModel',
    ]);
  });

  it('passes on the sentence and the code of a computer whose team turned local models off', async () => {
    const configuration = new Configuration();
    configuration.reply = {
      status: 'workspaceSettings',
      result: { kind: 'failure', message: 'The team has turned local models off.', code: 'host.local-models-off' },
    };
    await expect(configuration.refusal({ action: 'localRuntimeStatus' })).resolves.toEqual({
      code: 'host.local-models-off',
      message: 'The team has turned local models off.',
    });
  });

  it('passes on the sentence of a failure the computer gave no code for', async () => {
    const configuration = new Configuration();
    configuration.reply = {
      status: 'workspaceSettings',
      result: { kind: 'failure', message: 'That provider name is taken. Choose another name.' },
    };
    await expect(configuration.refusal({ action: 'localRuntimeStatus' })).resolves.toEqual({
      code: 'thread.host-rejected',
      message: 'That provider name is taken. Choose another name.',
    });
  });

  it('sends the team policy with the model list and the default model so the computer can apply it', async () => {
    const configuration = new Configuration();
    configuration.reply = { status: 'workspaceSettings', result: { kind: 'ok' } };
    const inputs: WorkspaceSettingsInput[] = [
      { action: 'models' },
      { action: 'defaultModel', model: { provider: 'llama-swap', modelId: 'qwen' } },
      { action: 'overview' },
    ];
    for (const input of inputs) await configuration.execute(input);
    expect(
      configuration.dispatched.map(([, command, policy]) => [(command as { input: unknown }).input, policy]),
    ).toEqual([
      [inputs[0], Configuration.policy],
      [inputs[1], Configuration.policy],
      [inputs[2], undefined],
    ]);
    expect(configuration.policies).toEqual([configuration.team, configuration.team]);
  });
});
