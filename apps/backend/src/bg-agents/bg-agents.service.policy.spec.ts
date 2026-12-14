import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { describe, expect, it, vi } from 'vitest';
import type { ProtectionBinding } from '../db/thread-protection.repository';
import { SandboxPackage, type ThreadProtectionService } from '../pi/thread-protection.service';
import { type RunPolicy, RunPolicyScope } from '../pi/run-policy';
import { AgentRunPolicies } from './agent-run-policies';
import {
  delivered,
  deliveredUnder,
  dir,
  faux,
  make,
  pendingDeliveries,
  project,
  refuseDeliveries,
  service,
  until,
  useBgAgentsService,
} from './bg-agents.service.testing';

useBgAgentsService();

describe('BgAgentsService under a run policy', () => {
  const refusals = { credential: 'No policy credential.', local: 'Local models are off.' };
  const watched = (responses: Parameters<typeof faux>[0]) => {
    const made = faux(responses);
    const requests: (RunPolicy | undefined)[] = [];
    const models = new Proxy(made.models, {
      get: (target, key) => {
        const value: unknown = Reflect.get(target, key);
        if (key !== 'streamSimple' || typeof value !== 'function') return value;
        return (...args: unknown[]): unknown => {
          requests.push(RunPolicyScope.current());
          return Reflect.apply(value, target, args);
        };
      },
    });
    const provider = made.model.slice(0, made.model.indexOf('/'));
    return { ...made, models, requests, team: { keys: { [provider]: 'team-key' }, refusals } };
  };
  const start = (model: string) =>
    service.spawn({ threadId: 'governed', name: 'one', role: 'worker', brief: 'Work.', model });

  it('does not retry a finished restricted child under the parent’s local credentials after restart', async () => {
    const first = watched([fauxAssistantMessage('Done.')]);
    const refusals = refuseDeliveries(Infinity);
    await service.open(first.models);
    const row = await RunPolicyScope.run(first.team, () => start(first.model));
    await until(() => refusals.failed > 0, 'the restricted delivery failed');
    expect((await service.get(row.id))?.status).toBe('done');
    expect(await pendingDeliveries()).toBe(1);
    await service.close();
    make();
    await service.open(faux([]).models);
    await service.retryDeliveries();
    expect(await pendingDeliveries()).toBe(0);
    expect(delivered).toEqual([]);
  });

  it('sends the requests and the report turn of an agent started in a restricted run under that run policy', async () => {
    const fixture = watched([fauxAssistantMessage('Done.')]);
    await service.open(fixture.models);
    const row = await RunPolicyScope.run({ ...fixture.team, skillContext: 'Skills.', adoptDefaultModel: true }, () =>
      start(fixture.model),
    );
    await until(async () => delivered.length === 1, 'the ending told to the thread');
    expect((await service.get(row.id))?.status).toBe('done');
    expect(fixture.requests).toEqual([fixture.team]);
    expect(deliveredUnder).toEqual([fixture.team]);
  });

  it('keeps an agent started outside a run policy outside one, although the store was opened inside a restricted run', async () => {
    const fixture = watched([fauxAssistantMessage('Done.')]);
    await RunPolicyScope.run(fixture.team, () => service.open(fixture.models));
    await start(fixture.model);
    await until(async () => delivered.length === 1, 'the ending told to the thread');
    expect(fixture.requests).toEqual([undefined]);
    expect(deliveredUnder).toEqual([undefined]);
  });

  it('refuses to start an agent on a model the run policy refuses, and to hand work to an agent from outside the policy', async () => {
    const fixture = watched([fauxAssistantMessage('Done.')]);
    await service.open(fixture.models);
    const off = { keys: {}, localModelsDisabled: true, refusals };
    await expect(RunPolicyScope.run(off, () => start(fixture.model))).rejects.toThrow('Local models are off.');
    expect(await service.list('governed')).toEqual([]);
    const row = await start(fixture.model);
    await until(async () => (await service.get(row.id))?.status === 'done', 'the local agent done');
    await expect(
      RunPolicyScope.run(fixture.team, () => service.send(row.id, 'More.', 'followUp', 'second')),
    ).rejects.toThrow(AgentRunPolicies.OUTSIDE);
    expect(fixture.requests).toEqual([undefined]);
  });

  it('holds an agent of a restricted run after a restart, when its policy is gone: no request, no more work, only a stop', async () => {
    const first = watched([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Go on?', kind: 'user' })], { stopReason: 'toolUse' }),
    ]);
    await service.open(first.models);
    const row = await RunPolicyScope.run(first.team, () => start(first.model));
    await until(async () => (await service.userQuestions('governed')).length === 1, 'question waiting');
    await service.close();
    make();
    const second = watched([fauxAssistantMessage('Never sent.')]);
    await service.open(second.models);
    expect((await service.get(row.id))?.status).toBe('blocked');
    await expect(service.send(row.id, 'More.', 'followUp', 'second')).rejects.toThrow(AgentRunPolicies.ENDED);
    await expect(service.resumeAgent(row.id)).rejects.toThrow(AgentRunPolicies.ENDED);
    expect(second.requests).toEqual([]);
    await service.stop(row.id);
    expect((await service.get(row.id))?.status).toBe('stopped');
  });

  it('gives a finished agent of a restricted run no more work once a restart ended its policy', async () => {
    const first = watched([fauxAssistantMessage('Done.')]);
    await service.open(first.models);
    const row = await RunPolicyScope.run(first.team, () => start(first.model));
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent done');
    await service.close();
    make();
    const second = watched([fauxAssistantMessage('Never sent.')]);
    await service.open(second.models);
    await expect(service.send(row.id, 'More.', 'followUp', 'second')).rejects.toThrow(AgentRunPolicies.ENDED);
    expect(second.requests).toEqual([]);
  });
});

describe('BgAgentsService', () => {
  function protectionFixture(mode: 'bypass' | 'sandboxed' = 'sandboxed') {
    let binding: ProtectionBinding = { version: 1, mode, generation: 7, experimentalWindowsAccepted: false };
    const client = {
      request: vi.fn(async () => ({ ok: true, value: undefined })),
      close: vi.fn(async () => undefined),
    };
    const owner = vi.fn(async () => client);
    const release = vi.fn(async () => undefined);
    const setAgentGuard = vi.fn();
    const protection = {
      binding: () => ({ ...binding }),
      owner,
      release,
      forget: release,
      setAgentGuard,
    } as unknown as ThreadProtectionService;
    vi.spyOn(SandboxPackage, 'load').mockImplementation(async (entry) => {
      if (entry !== 'durable') throw new Error('The agents never load the sandbox core directly.');
      return (await import('@pi-kit/sandbox/durable')) as never;
    });
    return {
      protection,
      owner,
      release,
      setAgentGuard,
      change: (mode: 'bypass' | 'sandboxed') => {
        binding = { ...binding, mode, generation: 8 };
      },
    };
  }

  it('persists child protection before submission and keeps it after parent opt-out and restart', async () => {
    const fixture = protectionFixture();
    make(fixture.protection);
    const first = faux([fauxAssistantMessage('First task done.')]);
    await service.open(first.models);
    const row = await service.spawn({
      threadId: 'protected',
      name: 'one',
      role: 'worker',
      brief: 'Work.',
      model: first.model,
    });
    await until(async () => (await service.get(row.id))?.status === 'done', 'protected task done');
    expect(fixture.owner).toHaveBeenCalledWith(
      `agent:${row.id}`,
      project,
      expect.objectContaining({ mode: 'sandboxed', generation: 7 }),
    );
    fixture.change('bypass');
    await service.close();
    expect(fixture.release).toHaveBeenCalledWith(`agent:${row.id}`);
    fixture.owner.mockClear();
    make(fixture.protection);
    await service.open(faux([fauxAssistantMessage('Second task done.')]).models);
    await service.send(row.id, 'More work.', 'followUp', 'second');
    await until(async () => fixture.owner.mock.calls.length > 0, 'saved owner binding');
    expect(fixture.owner).toHaveBeenCalledWith(
      `agent:${row.id}`,
      project,
      expect.objectContaining({ mode: 'sandboxed', generation: 7 }),
    );
  });

  it('keeps saved Bypass children off the sandbox even when the parent opts in later', async () => {
    const fixture = protectionFixture('bypass');
    make(fixture.protection);
    const first = faux([fauxAssistantMessage('First task done.')]);
    await service.open(first.models);
    const row = await service.spawn({
      threadId: 'off',
      name: 'legacy',
      role: 'worker',
      brief: 'Work.',
      model: first.model,
    });
    await until(async () => (await service.get(row.id))?.status === 'done', 'bypass task done');
    fixture.change('sandboxed');
    await service.close();
    make(fixture.protection);
    await service.open(faux([fauxAssistantMessage('Second task done.')]).models);
    await service.send(row.id, 'More work.', 'followUp', 'second');
    await until(async () => (await service.get(row.id))?.status === 'done', 'saved bypass task done');
    expect(fixture.owner).not.toHaveBeenCalled();
  });

  it('holds interrupted protected work before resume and generic resume cannot replay it', async () => {
    const fixture = protectionFixture();
    make(fixture.protection);
    const first = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Wait for review?', kind: 'user' })], {
        stopReason: 'toolUse',
      }),
    ]);
    await service.open(first.models);
    const row = await service.spawn({
      threadId: 'protected',
      name: 'held',
      role: 'worker',
      brief: 'Work.',
      model: first.model,
    });
    await until(async () => (await service.userQuestions('protected')).length === 1, 'question waiting');
    expect(await fixture.setAgentGuard.mock.calls[0][0]('protected')).toBe(true);
    await service.close();
    fixture.owner.mockClear();
    make(fixture.protection);
    await service.open(faux([]).models);
    expect((await service.get(row.id))?.status).toBe('blocked');
    await expect(service.resumeAgent(row.id)).rejects.toThrow(/cannot be replayed/);
    await expect(service.discardCleanup(row.id)).rejects.toThrow(/cannot be replayed/);
    await expect(service.send(row.id, 'retry', 'steer', 'retry')).rejects.toThrow(/cannot be replayed/);
    expect(fixture.owner).not.toHaveBeenCalled();
    await service.stop(row.id);
    expect(fixture.release).toHaveBeenCalledWith(`agent:${row.id}`);
  });

  it('stops an agent whose sandbox fails to start instead of leaving it at work', async () => {
    const fixture = protectionFixture();
    fixture.owner.mockRejectedValueOnce(new Error('The sandbox is unavailable.'));
    make(fixture.protection);
    const first = faux([fauxAssistantMessage('Never.')]);
    await service.open(first.models);
    await expect(
      service.spawn({ threadId: 'protected', name: 'one', role: 'worker', brief: 'Work.', model: first.model }),
    ).rejects.toThrow('The sandbox is unavailable.');
    expect(await fixture.setAgentGuard.mock.calls[0][0]('protected')).toBe(false);
    expect(fixture.release).toHaveBeenCalled();
  });

  it('refuses to spawn while the project has switched agents off, with the reason', async () => {
    const { models, model } = faux([fauxAssistantMessage('Never.')]);
    await service.open(models);
    await service.close();
    make(undefined, {
      deliver: async () => undefined,
      allowed: async () => 'Background agents are off for this project: switch them on in Settings › Projects.',
    });
    await service.open(models);
    await expect(service.spawn({ threadId: 't1', name: 'a', role: 'r', brief: 'b', model })).rejects.toThrow(
      'switch them on',
    );
    expect(await service.list('t1')).toEqual([]);
  });

  it('turns a blocked action into a question: Deny keeps the file as it is, Allow once lets the call through, Allow all stops the asking', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('write', { path: 'notes.md', content: 'first' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('write', { path: 'notes.md', content: 'second' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('write', { path: 'notes.md', content: 'third' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('write', { path: 'notes.md', content: 'fourth' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Done.'),
    ]);
    await service.open(models);
    const starts: string[] = [];
    service.onToolStart((start) => {
      starts.push(`${start.toolName} ${start.args['path']} in ${start.cwd}`);
    });
    const row = await service.spawn({ threadId: 't1', name: 'reviewer', role: 'reviewer', brief: 'Review.', model });
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the block question');
    const first = (await service.userQuestions('t1'))[0];
    expect(first.request).toMatchObject({
      method: 'select',
      options: ['Allow once', 'Allow all', 'Deny'],
      agent: 'reviewer',
    });
    expect(first.request.title).toContain('wants to run write on notes.md');
    await service.answerInterrupt(first.id, { value: 'Deny' });
    await until(
      async () =>
        (await service.userQuestions('t1')).length === 1 && (await service.userQuestions('t1'))[0].id !== first.id,
      'the second block question',
    );
    expect(existsSync(join(dir, 'notes.md'))).toBe(false);
    await service.answerInterrupt((await service.userQuestions('t1'))[0].id, { value: 'Allow once' });
    await until(
      async () =>
        (await service.userQuestions('t1')).length === 1 && readFileSync(join(dir, 'notes.md'), 'utf8') === 'second',
      'the third block question',
    );
    // "Allow all": the third write goes through, the fourth is not asked about, and the agent is `edit` from here on.
    await service.answerInterrupt((await service.userQuestions('t1'))[0].id, { value: 'Allow all' });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toBe('fourth');
    expect((await service.get(row.id))?.permission).toBe('edit');
    expect(starts).toEqual([`write notes.md in ${dir}`, `write notes.md in ${dir}`, `write notes.md in ${dir}`]);
    const view = await (await service.conversationOf(row.id))!.context(BACKGROUND_CONTEXT);
    const results = view.entries
      .filter((entry) => entry.kind === 'pi.tool-result')
      .map((entry) => entry.model?.[0] as { isError?: boolean; content?: { text?: string }[] });
    expect(results[0].isError).toBe(true);
    expect(results[0].content?.[0]?.text).toContain('did not allow');
    expect(results[1].isError).toBeFalsy();
    expect(results[2].isError).toBeFalsy();
    expect(results[3].isError).toBeFalsy();
  });
});
