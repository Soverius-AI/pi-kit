import {
  Body,
  Controller,
  type INestApplication,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  Post,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { ModelList } from '@pi-kit/protocol';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AguiController } from '../agui/agui.controller';
import { AguiService } from '../agui/agui.service';
import type { ChipResources } from '../agui/chip-expansion';
import type { PiSessionService } from '../pi/pi-session.service';
import { type RunPolicy, RunPolicyScope } from '../pi/run-policy';
import { ThreadsRepository } from '../db/threads.repository';
import { DesktopBridge } from '../desktop/desktop-bridge';
import type { CloudHostPolicy } from './cloud-host-policy.service';
import { CloudLink } from './cloud-link';
import { CloudRunPolicy } from './cloud-run-policy';
import { CloudRunPolicyMiddleware } from './cloud-run-policy.middleware';
import { CloudSkills } from './cloud-skills.service';
import { ConnectorKey } from './connector-key';

class Host {
  static readonly key = 'k'.repeat(43);
  static readonly refusals = {
    credential: 'This model has no credential in the active team policy.',
    local: 'The team has turned local models off.',
  };
  static readonly resources: ChipResources = {
    skills: [{ name: 'engineering', filePath: '/skills/engineering/SKILL.md', baseDir: '/skills/engineering' }],
    templates: [],
    read: () => 'Write tests first.',
    stripFrontmatter: (content) => content,
  };

  required: string[] | undefined;
  localModelsDisabled = false;
  readonly policies: CloudRunPolicy;

  constructor(cloudWorkspace = false) {
    this.policies = new CloudRunPolicy(
      { current: { workspace: cloudWorkspace ? { projects: [] } : undefined } },
      Object.defineProperty(
        {
          ready: Promise.resolve(),
          localSkills: () => (this.required ? { requiredSkills: this.required } : undefined),
        },
        'localModelsDisabled',
        { get: () => this.localModelsDisabled },
      ) as unknown as CloudHostPolicy,
      new CloudSkills({ dataDir: '/unused', defaultCwd: '/unused' } as ConstructorParameters<typeof CloudSkills>[0]),
      { usePolicySource: () => undefined } as unknown as PiSessionService,
    );
  }

  admit(active?: RunPolicy) {
    return this.policies.admit(active, async () => Host.resources);
  }
}

describe('CloudRunPolicy', () => {
  it('leaves a run on a host without team skills alone', async () => {
    await expect(new Host().admit()).resolves.toBeUndefined();
  });

  it("adds the linked host's required skills to a local run, without team credentials", async () => {
    const host = new Host();
    host.required = ['engineering'];
    const policy = await host.admit();
    expect(policy).toEqual({ keys: {}, skillContext: expect.stringContaining('Write tests first.') });
  });

  it("uses the Cloud run's own skill list and keeps its credentials", async () => {
    const host = new Host();
    host.required = ['engineering'];
    const run = (requiredSkills: string[]) =>
      host.policies.run({ requiredSkills, keys: { anthropic: 'team-key' } }, async () => {
        const active = RunPolicyScope.current();
        return { active, admitted: await host.admit(active) };
      });
    const none = await run([]);
    expect(none.admitted).toEqual({ ...none.active, skillContext: undefined });
    const own = await run(['engineering']);
    expect(own.admitted).toEqual({ ...own.active, skillContext: expect.stringContaining('Write tests first.') });
    expect(await host.admit(own.admitted)).toEqual(own.admitted);
    expect(own.admitted?.keys).toEqual({ anthropic: 'team-key' });
  });

  it('waits for the saved host policy before it admits a run', async () => {
    const waiting: (() => void)[] = [];
    const policies = new CloudRunPolicy(
      { current: {} },
      {
        ready: new Promise<void>((resolve) => waiting.push(resolve)),
        localSkills: () => undefined,
        localModelsDisabled: false,
      } as unknown as CloudHostPolicy,
      {} as CloudSkills,
      { usePolicySource: () => undefined } as unknown as PiSessionService,
    );
    const admitted: unknown[] = [];
    const admitting = policies.admit(undefined, async () => Host.resources).then((policy) => admitted.push(policy));
    await new Promise((resolve) => setImmediate(resolve));
    expect(admitted).toEqual([]);
    for (const resume of waiting) resume();
    await admitting;
    expect(admitted).toEqual([undefined]);
  });

  it('refuses a run whose required skill is not installed', async () => {
    const host = new Host();
    host.required = ['security'];
    await expect(host.admit()).rejects.toThrow('A required team skill is unavailable: security.');
  });

  it('marks a Cloud workspace run so the session adopts the default model the team has a key for', () => {
    const policy = { requiredSkills: ['engineering'], keys: { anthropic: 'team-key' } };
    expect(new Host(true).policies.run(policy, () => RunPolicyScope.current())).toEqual({
      keys: policy.keys,
      refusals: Host.refusals,
      adoptDefaultModel: true,
    });
    expect(new Host().policies.run(policy, () => RunPolicyScope.current())?.adoptDefaultModel).toBe(false);
  });

  it('lets a run that is in flight finish under its policy when the computer is unlinked', async () => {
    const link = new CloudLink(
      {
        managedHost: { origin: 'https://cloud.example.test', id: crypto.randomUUID(), key: Host.key },
        cloudWorkspace: { projects: [] },
      },
      new DesktopBridge(),
    );
    const policies = new CloudRunPolicy(
      link,
      {
        ready: Promise.resolve(),
        localSkills: () => undefined,
        localModelsDisabled: false,
      } as unknown as CloudHostPolicy,
      {} as CloudSkills,
      { usePolicySource: () => undefined } as unknown as PiSessionService,
    );
    const policy = { requiredSkills: ['engineering'], keys: { anthropic: 'team-key' } };
    const scope = { keys: policy.keys, refusals: Host.refusals };
    const waiting: Array<() => void> = [];
    const untilUnlinked = new Promise<void>((resolve) => waiting.push(resolve));
    const run = policies.run(policy, async () => {
      const before = RunPolicyScope.current();
      await untilUnlinked;
      return [before, RunPolicyScope.current()];
    });
    link.replace({});
    for (const resume of waiting) resume();
    await expect(run).resolves.toEqual([
      { ...scope, adoptDefaultModel: true },
      { ...scope, adoptDefaultModel: true },
    ]);
    expect(policies.run(policy, () => RunPolicyScope.current())).toEqual({ ...scope, adoptDefaultModel: false });
  });
});

describe('CloudRunPolicy with local models', () => {
  const team = { requiredSkills: [], keys: { anthropic: 'team-key', gateway: 'gateway-key' } };
  const list: ModelList = {
    models: ['anthropic', 'openai', 'llama-swap', 'gateway'].map((provider) => ({
      provider,
      id: `${provider}-model`,
      name: provider,
      contextWindow: 8192,
      reasoning: false,
      levels: [],
    })),
    providers: [
      { id: 'anthropic', name: 'Anthropic', kind: 'api-key' },
      { id: 'openai', name: 'OpenAI', kind: 'subscription' },
      { id: 'llama-swap', name: 'llama-swap', kind: 'local', address: '127.0.0.1:8080' },
      { id: 'gateway', name: 'Gateway', kind: 'local', address: '10.0.0.5:4000' },
    ],
    current: { provider: 'llama-swap', id: 'llama-swap-model' },
    thinkingLevel: 'off',
    thinkingLevels: [],
    pinned: [
      { provider: 'openai', id: 'openai-model' },
      { provider: 'llama-swap', id: 'llama-swap-model' },
    ],
    defaults: {},
  };
  const providers = (catalog: ModelList) => catalog.providers.map(({ id }) => id);

  it('keeps keyed and local providers in the Cloud catalog when the team has keys', () => {
    const catalog = new Host().policies.catalog(team, list);
    expect(providers(catalog)).toEqual(['anthropic', 'llama-swap', 'gateway']);
    expect(catalog.models.map(({ provider }) => provider)).toEqual(['anthropic', 'llama-swap', 'gateway']);
    expect(catalog.pinned).toEqual([{ provider: 'llama-swap', id: 'llama-swap-model' }]);
    expect(catalog.current).toEqual(list.current);
  });

  it('leaves the catalog as it is when the team has no keys', () => {
    expect(new Host().policies.catalog({ keys: {} }, list)).toEqual(list);
  });

  it('hides local providers without a team key once the team turned local models off', () => {
    const host = new Host();
    host.localModelsDisabled = true;
    const catalog = host.policies.catalog(team, list);
    expect(providers(catalog)).toEqual(['anthropic', 'gateway']);
    expect(catalog.current).toBeNull();
    expect(catalog.pinned).toEqual([]);
    expect(providers(host.policies.catalog({ keys: {} }, list))).toEqual(['anthropic', 'openai']);
    expect(host.policies.permits(team, list, 'llama-swap')).toBe(false);
    expect(host.policies.permits(team, list, 'gateway')).toBe(true);
  });

  it('permits a model change to a local provider and refuses one to a provider without a key', () => {
    const { policies } = new Host();
    expect(policies.permits(team, list, 'llama-swap')).toBe(true);
    expect(policies.permits(team, list, 'anthropic')).toBe(true);
    expect(policies.permits(team, list, 'openai')).toBe(false);
    expect(policies.permits(team, list, 'unknown')).toBe(false);
    expect(policies.permits({ keys: {} }, list, 'openai')).toBe(true);
  });

  it('carries the team switch into the run so local providers lose their exemption', () => {
    const host = new Host();
    expect(host.policies.run(team, () => RunPolicyScope.current())?.localModelsDisabled).toBeUndefined();
    host.localModelsDisabled = true;
    expect(host.policies.run(team, () => RunPolicyScope.current())).toMatchObject({
      keys: team.keys,
      localModelsDisabled: true,
    });
    expect(host.policies.credentials({ keys: {} })).toEqual({
      keys: {},
      localModelsDisabled: true,
      refusals: Host.refusals,
    });
  });
});

describe('CloudRunPolicyMiddleware on the routes that ask a model', () => {
  let app: INestApplication | undefined;
  const seen: { policy: RunPolicy | undefined; body: unknown; connector: string | null }[] = [];

  afterEach(async () => {
    await app?.close();
    app = undefined;
    seen.length = 0;
  });

  async function post(path: string, body: unknown, key?: string): Promise<number> {
    return (await answer(path, body, key)).status;
  }

  async function answer(path: string, body: unknown, key?: string): Promise<{ status: number; body: unknown }> {
    const host = new Host();
    @Controller(['threads/:id', 'rooms/:id'])
    class Threads {
      @Post(['compact', 'navigate', 'seen', 'messages'])
      write(@Body() body: unknown): { ok: true } {
        seen.push({ policy: RunPolicyScope.current(), body, connector: null });
        return { ok: true };
      }
    }
    @Module({
      controllers: [AguiController, Threads],
      providers: [
        {
          provide: AguiService,
          useValue: {
            handle: async (request: Request) => {
              seen.push({
                policy: RunPolicyScope.current(),
                body: await request.json(),
                connector: request.headers.get(ConnectorKey.HEADER),
              });
              return new Response('ok');
            },
          },
        },
        {
          provide: ConnectorKey,
          useValue: new ConnectorKey({ current: { host: { origin: '', id: '', key: Host.key } } }),
        },
        { provide: CloudRunPolicy, useValue: host.policies },
        { provide: ThreadsRepository, useValue: { isRoomThread: async (id: string) => id === 'room-lead' } },
        CloudRunPolicyMiddleware,
      ],
    })
    class Bridge implements NestModule {
      configure(consumer: MiddlewareConsumer): void {
        consumer.apply(CloudRunPolicyMiddleware).forRoutes(...CloudRunPolicyMiddleware.ROUTES);
      }
    }
    app = (await Test.createTestingModule({ imports: [Bridge] }).compile()).createNestApplication({ logger: false });
    app.use((_req: unknown, _res: unknown, next: () => void) => RunPolicyScope.relayed.run(true, next));
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { [ConnectorKey.HEADER]: key } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  }

  it.each([
    '/api/threads/room-lead/seen',
    '/api/copilotkit/agent/pi/connect',
    '/api/copilotkit/agent/pi/run',
    '/api/copilotkit/agent/pi/stop/room-lead',
  ])('keeps room threads off the generic relay at %s', async (path) => {
    expect(await post(path, { threadId: 'room-lead' })).toBe(404);
    expect(seen).toEqual([]);
  });

  const teamPolicy = { requiredSkills: [], keys: { anthropic: 'team-key' } };

  it('runs the request under the team policy and hands the agent the message without it', async () => {
    const status = await post(
      CloudRunPolicyMiddleware.RUN_PATH,
      { threadId: 't1', piKitRemoteTeamPolicy: teamPolicy },
      Host.key,
    );
    expect(status).toBeLessThan(300);
    expect(seen).toEqual([
      {
        policy: { keys: teamPolicy.keys, refusals: Host.refusals, adoptDefaultModel: false },
        body: { threadId: 't1' },
        connector: null,
      },
    ]);
  });

  it.each([
    ['a room message', '/api/rooms/8a474c1d-39d5-48a5-b80e-31185c6f90df/messages', { text: 'Read', route: 'lead' }],
    ['a compaction', '/api/threads/t1/compact', { instructions: 'Keep the plan.' }],
    ['a branch summary', '/api/threads/t1/navigate', { targetId: 'e1', summarize: true }],
  ])('runs %s the connector sends under the team policy, without the policy in its body', async (_, path, body) => {
    await expect(post(path, { ...body, piKitRemoteTeamPolicy: teamPolicy }, Host.key)).resolves.toBeLessThan(300);
    expect(seen).toEqual([
      {
        policy: {
          keys: teamPolicy.keys,
          refusals: Host.refusals,
          adoptDefaultModel: false,
          ...(path.includes('/rooms/') ? { roomHostOnly: true } : {}),
        },
        body,
        connector: null,
      },
    ]);
  });

  it('leaves a compaction on the computer itself outside any policy', async () => {
    await post('/api/threads/t1/compact', {});
    expect(seen).toEqual([{ policy: undefined, body: {}, connector: null }]);
  });

  it('passes an ordinary run through without a policy and never forwards the connector key', async () => {
    await post(CloudRunPolicyMiddleware.RUN_PATH, { threadId: 't1' }, Host.key);
    expect(seen).toEqual([{ policy: undefined, body: { threadId: 't1' }, connector: null }]);
  });

  it.each([
    ['without the connector key', CloudRunPolicyMiddleware.RUN_PATH, undefined],
    ['with another key', CloudRunPolicyMiddleware.RUN_PATH, 'another-key'],
    ['on another AG-UI route', '/api/copilotkit/agent/pi/connect', Host.key],
    ['on a compaction without the connector key', '/api/threads/t1/compact', undefined],
    ['on a write that asks no model', '/api/threads/t1/seen', Host.key],
  ])('refuses a team policy sent %s', async (_, path, key) => {
    await expect(post(path, { piKitRemoteTeamPolicy: teamPolicy }, key)).resolves.toBe(403);
    expect(seen).toEqual([]);
  });

  it('answers a refused team policy with a 403, its sentence and a code the connector can match', async () => {
    await expect(answer(CloudRunPolicyMiddleware.RUN_PATH, { piKitRemoteTeamPolicy: teamPolicy })).resolves.toEqual({
      status: 403,
      body: {
        statusCode: 403,
        message: 'The enrolled Cloud connector must authorize the run policy.',
        error: 'Forbidden',
        code: 'host.run-policy-refused',
      },
    });
  });

  it('answers a malformed team policy without a code', async () => {
    const malformed = await answer(
      CloudRunPolicyMiddleware.RUN_PATH,
      { piKitRemoteTeamPolicy: { keys: 'none' } },
      Host.key,
    );
    expect(malformed).toEqual({
      status: 400,
      body: { statusCode: 400, message: 'Invalid managed team policy.', error: 'Bad Request' },
    });
  });

  it('rejects a malformed team policy from the connector', async () => {
    await expect(
      post(CloudRunPolicyMiddleware.RUN_PATH, { piKitRemoteTeamPolicy: { keys: 'none' } }, Host.key),
    ).resolves.toBe(400);
    expect(seen).toEqual([]);
  });
});
