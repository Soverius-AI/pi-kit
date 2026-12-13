import { type BaseEvent, EventType, verifyEvents } from '@ag-ui/client';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { firstValueFrom, from, toArray } from 'rxjs';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { describe, expect, it } from 'vitest';
import { AGENT_LIVE_SYNC_RUN } from '@pi-kit/protocol';
import { ThreadsRepository } from '../db/threads.repository';
import { EventLogRepository } from '../db/event-log.repository';
import type { BgAgentRow } from './bg-agents.repository';
import {
  activityAfter,
  agents,
  database,
  delivered,
  faux,
  make,
  pendingDeliveries,
  refuseDeliveries,
  runner,
  service,
  until,
  useBgAgentsService,
} from './bg-agents.service.testing';

useBgAgentsService();

describe('BgAgentsService', () => {
  it('delivers a report to the thread once, answers agent_send and agent_wait, and a deleted thread takes its agents along', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('report', { text: 'Tests pass.' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Still here?'),
      fauxAssistantMessage('Bye.'),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    expect(await service.wait(row.id)).toBe('done');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({
      threadId: 't1',
      content: 'Report from agent "tester": Tests pass.',
      details: { agentId: row.id, name: 'tester' },
    });
    expect((delivered[0].details as { reportId: string }).reportId).toBeTruthy();
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow)).toMatchObject({
      id: row.id,
      name: 'tester',
      status: 'done',
      report: 'Tests pass.',
      blocked: null,
    });
    expect(Object.keys(service.toAgent((await service.get(row.id)) as BgAgentRow))).not.toContain('cleanup');
    // A follow-up that ends without a report is told to the main agent all the same: the old report answered the old task.
    await service.send(row.id, 'One more thing.', 'followUp', 'send:c9');
    await until(
      async () => delivered.length === 2 && (await service.get(row.id))?.status === 'done',
      'the follow-up to finish',
    );
    expect(delivered[1]).toMatchObject({
      threadId: 't1',
      content: 'Agent "tester" ended without a report.',
      details: { agentId: row.id, name: 'tester', ref: expect.stringMatching(/^end:/) },
    });
    const log = new EventLogRepository(database);
    expect(await log.count(row.id)).toBeGreaterThan(0);
    await service.deleteThread('t1');
    expect(await service.list('t1')).toEqual([]);
    expect(await log.count(row.id)).toBe(0); // the transcript goes with the agent
  });

  it('tells the main agent when a run fails, once, and not when the agent was stopped', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([], { stopReason: 'error', errorMessage: '401 Unauthorized' }),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'broken', role: 'tester', brief: 'Test.', model });
    expect(await service.wait(row.id)).toBe('failed');
    await until(async () => delivered.length === 1, 'the failure to reach the thread');
    expect(delivered[0]).toMatchObject({
      threadId: 't1',
      content: expect.stringMatching(/^Agent "broken" failed: /),
      details: { agentId: row.id, name: 'broken', ref: expect.stringMatching(/^end:/) },
    });
    // Its transcript replays to the live state it ended in: why the run ended without an answer, nothing in flight.
    const replayed = async () =>
      activityAfter((await new EventLogRepository(database).read(row.id)).map((stored) => stored.event))?.docs[
        'pi.live'
      ];
    await until(async () => (await replayed())?.['runFailure'] !== undefined, 'the failure in the replayed live state');
    expect(await replayed()).toMatchObject({ runFailure: { reason: 'model_error' } });
    expect((await replayed())?.['run']).toBeUndefined();
    // A change while it is idle is a sync run in its log: counted on the agent, and the thread's list told, so a transcript joins.
    const syncs = service.toAgent((await service.get(row.id))!).liveSyncs;
    expect(syncs).toEqual(expect.any(Number));
    const told: string[] = [];
    const quiet = service.onChange((threadId) => void told.push(threadId));
    await (await service.conversationOf(row.id))!.configure({ maxTurns: 3 }, BACKGROUND_CONTEXT);
    await until(async () => service.toAgent((await service.get(row.id))!).liveSyncs === syncs + 1, 'the sync run');
    await until(async () => told.includes('t1'), 'the change listener');
    quiet();
    expect(told).toContain('t1');
    const logged = (await new EventLogRepository(database).read(row.id)).map((stored) => stored.event);
    const sync = logged
      .map(
        (event) =>
          event.type === EventType.RUN_STARTED &&
          String((event as { runId?: string }).runId).startsWith(AGENT_LIVE_SYNC_RUN),
      )
      .lastIndexOf(true);
    expect(logged.slice(sync + 1).map((event) => event.type)).toEqual([
      EventType.ACTIVITY_DELTA,
      EventType.RUN_FINISHED,
    ]);
    expect(JSON.stringify(logged[sync + 1])).toContain('/docs/pi.agent/maxTurns');
    // A restart follows only unfinished agents: the failure is not said again.
    await service.close();
    await service.open(models);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(delivered).toHaveLength(1);
  });

  it('routes a main question to the thread once, settles it with agent_reply, and shows "answered by main agent"', async () => {
    const { models, model } = faux([
      fauxAssistantMessage(
        [fauxToolCall('ask', { question: 'Must mul accept bigint?', kind: 'main', choices: ['yes', 'no'] })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Numbers only, then.'),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    // A transcript opened now follows the agent live, through the same observable the runtime streams to a client.
    const live: { type: string; content?: string }[] = [];
    const following = runner
      .connect({ threadId: row.id, agentId: 'pi-bg' } as never)
      .subscribe((event) => live.push(event as { type: string; content?: string }));
    await until(async () => delivered.length > 0, 'the question to reach the thread');
    expect(delivered[0]).toMatchObject({
      threadId: 't1',
      content: expect.stringContaining('Question from agent "tester"'),
    });
    expect(delivered[0].content).toContain('Choices: yes | no');
    const { questionId } = delivered[0].details as { questionId: string; ref: string };
    expect((delivered[0].details as { ref: string }).ref).toBe(questionId);
    await until(
      async () => service.toAgent((await service.get(row.id)) as BgAgentRow).question?.id === questionId,
      'the panel to show the question',
    );
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow).question).toMatchObject({
      kind: 'main',
      choices: ['yes', 'no'],
      forwarded: false,
      expiresAt: null,
    });
    expect(await service.userQuestions('t1')).toEqual([]);
    await expect(service.answerInterrupt('agent-question:nope:x', { value: 'y' })).rejects.toThrow('no question');
    expect(await service.answerInterrupt('not-an-agent-question', { value: 'y' })).toBe(false);
    await service.reply(row.id, questionId, 'No, numbers only.');
    await expect(service.reply(row.id, questionId, 'Again?')).rejects.toThrow('already answered');
    await until(
      async () => (await service.get(row.id))?.status === 'done' && delivered.length === 2,
      'the agent to finish',
    );
    expect(delivered[1].content).toBe('Agent "tester" ended without a report.'); // no receipt for the main agent's own answer
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow)).toMatchObject({
      question: null,
      answered: { question: 'Must mul accept bigint?', text: 'No, numbers only.', by: 'main' },
    });
    const view = await (await service.conversationOf(row.id))!.context(BACKGROUND_CONTEXT);
    const result = view.entries.find((entry) => entry.kind === 'pi.tool-result')?.model?.[0] as {
      content?: { text?: string }[];
    };
    expect(result.content?.[0]?.text).toBe('Answered by main agent: No, numbers only.');
    // The agent's transcript (the `pi-bg` log the runner follows) carries the call and its result as they happened.
    const logged = (await new EventLogRepository(database).read(row.id)).map(
      (stored) => stored.event as { type: string; toolCallName?: string; content?: string },
    );
    expect(logged.some((event) => event.type === 'TOOL_CALL_START' && event.toolCallName === 'ask')).toBe(true);
    expect(logged.find((event) => event.type === 'TOOL_CALL_RESULT')?.content).toContain('Answered by main agent');
    // What a client replays passes the AG-UI verifier, so the transcript does not break on it.
    await firstValueFrom(
      from(logged.filter((event) => event.type !== 'CUSTOM') as unknown as BaseEvent[]).pipe(
        verifyEvents(false),
        toArray(),
      ),
    );
    await until(
      async () =>
        live.some((event) => event.type === 'TOOL_CALL_RESULT' && !!event.content?.includes('Answered by main agent')),
      'the live follower to get the answer',
    );
    following.unsubscribe();
  });

  it('settles a main question the main agent answers within the very turn that delivers it (the delivery waits for the turn)', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Which runner?', kind: 'main' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('node:test it is.'),
    ]);
    await service.open(models);
    await service.close();
    // A thread host whose delivery is the main agent's whole turn, reply included, as pi's `sendCustomMessage` with a turn behaves.
    make(undefined, {
      deliver: async (_threadId, message) =>
        void (
          message.customType === 'pikit.agent-question' &&
          (await service.reply(message.details.agentId, message.details.questionId as string, 'node:test'))
        ),
    });
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish', 20_000);
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow)).toMatchObject({
      question: null,
      answered: { text: 'node:test', by: 'main' },
    });
  });

  it('keeps a report the parent could not take across a restart and hands it over once', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('report', { text: 'Tests pass.' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Done.'),
    ]);
    const refusals = refuseDeliveries(Number.POSITIVE_INFINITY);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    await until(() => refusals.failed > 0, 'the refused handoff');
    // Shutdown drains the completion handler that discards the redundant end notification.
    await service.close();
    expect(delivered).toEqual([]);
    expect(await pendingDeliveries()).toBe(1);

    make();
    await service.open(faux([]).models);
    await until(async () => (await pendingDeliveries()) === 0, 'the kept report after the restart');
    // Settled once handed over: a further retry does not tell it twice.
    await service.retryDeliveries();
    expect(delivered).toEqual([
      expect.objectContaining({ threadId: 't1', content: 'Report from agent "tester": Tests pass.' }),
    ]);
  });

  it('retries a main question the parent could not take, tells it once, and lets the answer through', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Which runner?', kind: 'main' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('node:test it is.'),
    ]);
    const refusals = refuseDeliveries(1);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'tester', role: 'tester', brief: 'Test.', model });
    await until(() => refusals.failed === 1, 'the refused question');
    expect(delivered).toEqual([]);
    await until(async () => {
      await service.retryDeliveries();
      return delivered.length === 1;
    }, 'the question on retry');
    const { questionId } = delivered[0].details as { questionId: string };
    expect(delivered[0].content).toContain('Which runner?');
    // The ask tool running again (a restart) finds the question told.
    await (service as unknown as { questions: { asked(id: string, q: string): Promise<void> } }).questions.asked(
      row.id,
      questionId,
    );
    await service.retryDeliveries();
    expect(delivered).toHaveLength(1);
    await service.reply(row.id, questionId, 'node:test');
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
  });

  it("a user question (and a forwarded one) is the thread's to answer: a dialog in the thread state, the answer verbatim to the agent, a receipt to the main agent", async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Cover negative numbers too?', kind: 'main' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(
        [fauxToolCall('ask', { question: 'Change greet?', kind: 'user', choices: ['Keep as is', 'Change it'] })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Done.'),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'reviewer', role: 'reviewer', brief: 'Review.', model });
    await until(async () => delivered.length > 0, 'the main question');
    const first = (delivered[0].details as { questionId: string }).questionId;
    await service.forward(row.id, first, 'Your call.');
    await expect(service.reply(row.id, first, 'Yes')).rejects.toThrow('forwarded');
    expect(await service.userQuestions('t1')).toEqual([
      {
        id: `agent-question:${row.id}:${first}`,
        agentId: row.id,
        request: {
          method: 'input',
          title: 'Cover negative numbers too?',
          message: 'Your call.',
          agent: 'reviewer',
          toolCallId: expect.any(String),
        },
      },
    ]);
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow).question).toMatchObject({
      kind: 'user',
      forwarded: true,
      note: 'Your call.',
    });
    expect(await service.answerInterrupt(`agent-question:${row.id}:${first}`, { value: 'Yes' })).toBe(true);
    await until(async () => delivered.length === 2, 'the receipt');
    expect(delivered[1]).toMatchObject({
      content: 'The user answered agent "reviewer"\'s question "Cover negative numbers too?": Yes',
      details: { agentId: row.id, name: 'reviewer', ref: `${first}/answer` },
    });
    // The second question goes to the user directly: no message to the main agent, a select dialog in the thread.
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the user question');
    expect(delivered).toHaveLength(2);
    const [dialog] = await service.userQuestions('t1');
    expect(dialog.request).toMatchObject({ method: 'select', options: ['Keep as is', 'Change it'], agent: 'reviewer' });
    await expect(service.reply(row.id, dialog.id.split(':')[2], 'Keep as is')).rejects.toThrow('for the user');
    await service.answer(row.id, dialog.id.split(':')[2], 'cancelled', null);
    await until(async () => (await service.get(row.id))?.status === 'done', 'the agent to finish');
    expect(await service.userQuestions('t1')).toEqual([]);
    expect(delivered[2].content).toContain('dismissed');
    const view = await (await service.conversationOf(row.id))!.context(BACKGROUND_CONTEXT);
    const results = view.entries
      .filter((entry) => entry.kind === 'pi.tool-result')
      .map((entry) => (entry.model?.[0] as { content?: { text?: string }[] }).content?.[0]?.text);
    expect(results).toEqual([
      'Answered by the user: Yes',
      'The question was dismissed without an answer. Decide yourself and go on.',
    ]);
  });

  it.each(['deleting', 'missing'] as const)(
    'cancels a durable question on restart when the parent is %s',
    async (state) => {
      const { models, model } = faux([
        fauxAssistantMessage([fauxToolCall('ask', { question: 'Continue?', kind: 'user' })], { stopReason: 'toolUse' }),
      ]);
      await service.open(models);
      const row = await service.spawn({ threadId: 't1', name: 'worker', role: 'worker', brief: 'Ask.', model });
      await until(async () => (await service.userQuestions('t1')).length === 1, 'a durable question');
      await service.close();
      const threads = new ThreadsRepository(database);
      if (state === 'deleting') await threads.beginDeletion((await threads.get('t1'))!, 'delete');
      else await threads.delete('t1');
      expect(await agents.unfinished()).toEqual([]);
      make();
      await service.open(faux([]).models);
      expect((await service.get(row.id))?.status).toBe('stopped');
      await (await service.conversationOf(row.id))!.waitForIdle(BACKGROUND_CONTEXT);
      expect(await service.userQuestions('t1')).toEqual([]);
      expect(delivered).toEqual([]);
    },
  );

  it('keeps a question open until answered beyond a legacy deadline and across restart', async () => {
    const { models, model } = faux([
      fauxAssistantMessage(
        [fauxToolCall('ask', { question: 'Which style?', kind: 'user', default: 'fallback', timeoutMs: 1000 })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Accepted.'),
    ]);
    await service.open(models);
    const row = await service.spawn({ threadId: 't1', name: 'docs', role: 'docs', brief: 'Ask.', model });
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the question');
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await service.userQuestions('t1')).toHaveLength(1);
    expect((await service.userQuestions('t1'))[0].request.expiresAt).toBeUndefined();
    expect(service.toAgent((await service.get(row.id))!).question?.expiresAt).toBeNull();
    await service.close();
    await service.open(models);
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the recovered question');
    await service.answerInterrupt((await service.userQuestions('t1'))[0].id, { value: 'My choice' });
    expect(await service.wait(row.id)).toBe('done');
    expect(service.toAgent((await service.get(row.id))!).answered).toMatchObject({ by: 'user', text: 'My choice' });
  });

  it('accepts one concurrent answer and delivers only that answer to the agent and main thread', async () => {
    const { models, model } = faux([
      fauxAssistantMessage([fauxToolCall('ask', { question: 'Which implementation?', kind: 'user' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('Accepted.'),
    ]);
    await service.open(models);
    delivered.length = 0;
    const row = await service.spawn({ threadId: 't1', name: 'worker', role: 'implement', brief: 'Ask first.', model });
    await until(async () => (await service.userQuestions('t1')).length === 1, 'the user question');
    const [dialog] = await service.userQuestions('t1');
    const choices = ['First implementation', 'Second implementation'];
    const replies = await Promise.allSettled(choices.map((value) => service.answerInterrupt(dialog.id, { value })));
    expect(replies.filter((reply) => reply.status === 'fulfilled')).toHaveLength(1);
    const rejected = replies.find((reply) => reply.status === 'rejected');
    expect(rejected?.status === 'rejected' && String(rejected.reason)).toContain('already answered');
    const accepted = choices[replies.findIndex((reply) => reply.status === 'fulfilled')];
    await until(async () => (await service.get(row.id))?.status === 'done', 'the answered agent to finish');
    expect(service.toAgent((await service.get(row.id)) as BgAgentRow).answered).toMatchObject({
      by: 'user',
      text: accepted,
    });
    await until(async () => delivered.length === 2, 'the end of the run to reach the thread');
    expect(delivered[0].content).toContain(`: ${accepted}`);
    expect(delivered[1].content).toBe('Agent "worker" ended without a report.');
    const log = new EventLogRepository(database);
    await until(
      async () => (await log.read(row.id)).some((stored) => stored.event.type === 'TOOL_CALL_RESULT'),
      'the durable tool result',
    );
    const result = (await log.read(row.id)).find((stored) => stored.event.type === 'TOOL_CALL_RESULT')?.event;
    expect(result && 'content' in result ? result.content : undefined).toBe(`Answered by the user: ${accepted}`);
  });

  it("lets agents of one thread message each other: a message from the sender in the recipient's transcript", async () => {
    const { models, model } = faux([fauxAssistantMessage('Waiting.')]);
    await service.open(models);
    const recipient = await service.spawn({ threadId: 't1', name: 'tester', role: 'tests', brief: 'Wait.', model });
    expect(await service.wait(recipient.id)).toBe('done');
    const { provider } = faux([]);
    provider.setResponses([
      fauxAssistantMessage(
        [fauxToolCall('agent_send', { agent: recipient.id, text: 'Cover greet too.', mode: 'followUp' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Sent.'),
      fauxAssistantMessage('Got it.'),
    ]);
    models.setProvider(provider.provider);
    const sender = await service.spawn({
      threadId: 't1',
      name: 'reviewer',
      role: 'review',
      brief: 'Tell tester.',
      model,
    });
    await until(
      async () =>
        (await service.get(sender.id))?.status === 'done' && (await service.get(recipient.id))?.status === 'done',
      'both to finish',
    );
    const view = await (await service.conversationOf(recipient.id))!.context(BACKGROUND_CONTEXT);
    const inputs = view.entries
      .filter((entry) => entry.kind === 'pi.user')
      .map((entry) => (entry.model?.[0] as { content?: unknown }).content);
    expect(inputs).toContain(`Message from agent "reviewer" (agent ${sender.id}): Cover greet too.`);
    const logged = (await new EventLogRepository(database).read(recipient.id)).map(
      (stored) => stored.event as { type: string; name?: string },
    );
    expect(logged.find((event) => event.type === 'SUBAGENT_STARTED')).toMatchObject({ name: 'reviewer' });
    expect(service.toAgent((await service.get(sender.id)) as BgAgentRow)).toMatchObject({ turns: 2 });
    // Another thread's agent is refused.
    const stranger = await service.spawn({ threadId: 't2', name: 'x', role: 'r', brief: 'b', model });
    await expect(
      (
        service as unknown as { sendFrom: (a: string, b: string, t: string, m: 'steer', r: string) => Promise<void> }
      ).sendFrom(sender.id, stranger.id, 'hi', 'steer', 'send:1'),
    ).rejects.toThrow('no agent');
  });
});
