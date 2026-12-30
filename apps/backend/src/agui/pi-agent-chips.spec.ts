import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BaseEvent, type Message, type RunAgentInput } from '@ag-ui/client';
import { PROMPT_ACCEPTED_METADATA, type ReviewBatch, type SkillsEntry } from '@pi-kit/protocol';
import { firstValueFrom, toArray } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { PiPluginService } from '../pi/pi-plugin.service';
import { PiSessionService, type PromptOptions } from '../pi/pi-session.service';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import { TrustService } from '../pi/trust.service';
import type { LiteLlmService } from '../setup/litellm.service';
import type { ChipResources } from './chip-expansion';
import { PiAgent, type PiAgentOptions } from './pi-agent';

vi.mock('../pi/load-pi', () => ({
  loadPi: () => import('@earendil-works/pi-coding-agent'),
  loadPiMcp: () => import('@earendil-works/pi-mcp'),
}));
const { startFakeModel } = await import(new URL('../../../../e2e/support/fake-model.mjs', import.meta.url).href);

const pi = await import('@earendil-works/pi-coding-agent');
const root = `${dirname(fileURLToPath(import.meta.url))}/fixtures/skills`;
const resources: ChipResources = {
  skills: ['alpha', 'beta'].map((name) => ({ name, filePath: `${root}/${name}/SKILL.md`, baseDir: `${root}/${name}` })),
  templates: [{ name: 'greet', content: 'Greet $1 warmly.' }],
  read: (path) => readFileSync(path, 'utf8'),
  stripFrontmatter: pi.stripFrontmatter,
};

/** `PiSessionService.prompt` once pi starts a turn: the entries are written, their ids handed back, and only then comes the message. */
const accept = ({ review, skills, onAccepted }: PromptOptions) =>
  onAccepted?.({ review: review && 'r1', skills: skills && 's1' });

/** The pi session a run talks to, as far as a prompt needs it; it records what pi was given. */
function world(
  streaming = false,
  beforePrompt?: (threadId: string) => Promise<boolean>,
  overrides: object = {},
  signalFor?: PiAgentOptions['signalFor'],
) {
  const prompts: string[] = [];
  const queued: string[] = [];
  const entries: SkillsEntry[] = [];
  const sessions = {
    open: async () => ({ cwd: '/work', model: { provider: 'p', modelId: 'm' }, thinkingLevel: 'off' }),
    isStreaming: () => streaming,
    chipResources: async () => resources,
    prompt: async (_id: string, text: string, options: PromptOptions) => {
      prompts.push(text);
      if (options.skills) entries.push(options.skills);
      accept(options);
    },
    steer: async (_id: string, text: string) => void queued.push(text),
    followUp: async (_id: string, text: string) => void queued.push(text),
    subscribe: () => () => undefined,
    onUiEvent: () => () => undefined,
    onDialogRequested: () => () => undefined,
    pendingDialogs: () => [],
    mcpAppLookup: () => undefined,
    takeAbortedWhileWaiting: () => false,
    leafId: () => 'l1',
    abort: vi.fn(),
    ...overrides,
  } as unknown as PiSessionService;
  const reviewRecorded = vi.fn();
  const threads = {
    prepareRun: async () => ({ cwd: '/work', sessionPath: '/s.jsonl', title: undefined }),
    sessionOpened: () => undefined,
  };
  const agent = new PiAgent(sessions, {
    defaultCwd: '/work',
    threads: threads as never,
    carry: new Map(),
    relayMcp: (async () => undefined) as never,
    beforePrompt,
    signalFor,
    reviewRecorded,
  });
  const run = (text: string, forwardedProps: unknown, resume?: object[]): Promise<BaseEvent[]> =>
    firstValueFrom(
      agent
        .run({
          threadId: 't1',
          runId: 'r1',
          messages: [{ id: 'u1', role: 'user', content: text } as Message],
          tools: [],
          context: [],
          state: {},
          forwardedProps,
          resume,
        } as RunAgentInput)
        .pipe(toArray()),
    );
  return { prompts, queued, entries, run, reviewRecorded };
}

type Listener = (event: Record<string, unknown>) => void;

/** A session of two turns whose second one (`e3`) is branched from. Like pi, it tells its listeners about a message before it writes the entry. */
function branchWorld(
  overrides: object = {},
  signalFor?: PiAgentOptions['signalFor'],
  beforePrompt?: PiAgentOptions['beforePrompt'],
) {
  const message = (id: string, role: string, text: string) => ({
    type: 'message',
    id,
    message: { role, content: [{ type: 'text', text }] },
  });
  let entries: { type: string; id: string }[] = [
    message('e1', 'user', 'first'),
    message('e2', 'assistant', 'one'),
    message('e3', 'user', 'second'),
    message('e4', 'assistant', 'two'),
  ];
  const listeners = new Set<Listener>();
  const emit: Listener = (event) => listeners.forEach((listener) => listener(event));
  const write = async (entry: ReturnType<typeof message>): Promise<void> => {
    emit({ type: 'message_end', message: entry.message });
    entries.push(entry);
  };
  const navigate = vi.fn(async () => {
    entries = entries.slice(0, 2);
    return { cancelled: false, leafId: 'e2' };
  });
  const prompt = vi.fn(async (_id: string, text: string, options: PromptOptions): Promise<void> => {
    accept(options);
    await write(message('e5', 'user', text));
    const update = (assistantMessageEvent: object) => emit({ type: 'message_update', assistantMessageEvent });
    emit({ type: 'message_start', message: { role: 'assistant' } });
    update({ type: 'text_start', contentIndex: 0 });
    update({ type: 'text_delta', contentIndex: 0, delta: 'three' });
    await write(message('e6', 'assistant', 'three'));
    emit({ type: 'agent_settled', aborted: false });
  });
  const session = {
    entry: (_id: string, entryId: string) => entries.find(({ id }) => id === entryId),
    branch: () => ({ entries: [...entries] }),
    leafId: () => entries.at(-1)?.id,
    subscribe: (_id: string, listener: Listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    navigate,
    prompt,
    ...overrides,
  };
  const w = world(false, beforePrompt, session, signalFor);
  const run = (props: object = {}) => w.run('check the parser', { piKitBranchFrom: 'e3', ...props });
  /** The same prompt at the end of the session, without a branch. */
  const send = (props?: object) => w.run('check the parser', props);
  return { navigate, prompt, run, send, reviewRecorded: w.reviewRecorded };
}

const comment = { id: 'c1', file: 'a.ts', side: 'new', line: 3, snippet: 'x', text: 'why' };
const snapshots = (events: BaseEvent[]) => events.filter((e) => e.type === 'MESSAGES_SNAPSHOT');
const activities = (events: BaseEvent[]) => events.filter((e) => e.type === 'ACTIVITY_SNAPSHOT');
/** The events that name the message the host took. */
const receipts = (events: BaseEvent[]) => events.filter((e) => e.metadata?.[PROMPT_ACCEPTED_METADATA] !== undefined);
const receipt = { type: 'CUSTOM', metadata: { [PROMPT_ACCEPTED_METADATA]: 'u1' } };
/** What clears the draft: the kept turn and the submitted message under the client's id. */
const acknowledgement = {
  metadata: { [PROMPT_ACCEPTED_METADATA]: 'u1' },
  messages: [
    { id: 'e1', role: 'user', content: 'first' },
    { id: 'e2', role: 'assistant', content: 'one' },
    { id: 'u1', role: 'user', content: 'check the parser' },
  ],
};

const chip = (kind: 'skill' | 'prompt', name: string, pinned = false) => ({ kind, name, pinned });

describe('PiAgent: skill and prompt-template chips', () => {
  it('prompts pi with one block per chip and then the sentence, and records the chips with the sentence as a session entry', async () => {
    const w = world();
    const events = await w.run('check the parser', { skills: [chip('skill', 'alpha'), chip('skill', 'beta', true)] });
    expect(w.prompts).toHaveLength(1);
    const [prompt] = w.prompts;
    expect(prompt.indexOf('<skill name="alpha"')).toBe(0);
    expect(prompt.indexOf('<skill name="beta"')).toBeGreaterThan(prompt.indexOf('</skill>'));
    expect(prompt.endsWith('</skill>\n\ncheck the parser')).toBe(true);
    expect(w.entries).toEqual([
      {
        chips: [
          { kind: 'skill', name: 'alpha', pinned: false },
          { kind: 'skill', name: 'beta', pinned: true },
        ],
        text: 'check the parser',
      },
    ]);
    expect(events.find((e) => (e as { activityType?: string }).activityType === 'pi.skills')).toMatchObject({
      messageId: 'skills:s1',
      content: { chips: [{ name: 'alpha' }, { name: 'beta' }] },
    });
  });

  it('gives one chip and no text exactly what /skill:name gave, and expands a template with the sentence as its arguments', async () => {
    const one = world();
    await one.run('', { skills: [chip('skill', 'alpha')] });
    const real = (
      pi.AgentSession.prototype as unknown as { _expandSkillCommand(this: unknown, text: string): string }
    )._expandSkillCommand.call(
      {
        resourceLoader: { getSkills: () => ({ skills: resources.skills }) },
        _extensionRunner: { emitError: () => undefined },
      },
      '/skill:alpha',
    );
    expect(one.prompts).toEqual([real]);
    const template = world();
    await template.run('Ada', { skills: [chip('prompt', 'greet')] });
    expect(template.prompts).toEqual(['Greet Ada warmly.']);
    expect(template.entries[0].text).toBe('Ada');
  });

  it('leaves a message without chips, or with malformed ones, exactly as typed: a leading /skill:name stays pi’s to expand', async () => {
    const plain = world();
    await plain.run('/skill:alpha say hi', undefined);
    expect(plain.prompts).toEqual(['/skill:alpha say hi']);
    expect(plain.entries).toEqual([]);
    const broken = world();
    await broken.run('hello', { skills: [{ kind: 'extension', name: 'x' }] });
    expect(broken.prompts).toEqual(['hello']);
    expect(broken.entries).toEqual([]);
  });

  it('expands the chips of a message queued while pi runs, without a session entry', async () => {
    const w = world(true);
    await w.run('and this', { streamingBehavior: 'steer', skills: [chip('skill', 'beta')] });
    expect(w.prompts).toEqual([]);
    expect(w.queued).toHaveLength(1);
    expect(w.queued[0].startsWith('<skill name="beta"')).toBe(true);
    expect(w.queued[0].endsWith('</skill>\n\nand this')).toBe(true);
    expect(w.entries).toEqual([]);
  });

  it('shows no chips and keeps the review comments when pi refuses the prompt', async () => {
    const w = world(false, undefined, { prompt: async () => Promise.reject(new Error('no API key')) });
    const events = await w.run('check', { skills: [chip('skill', 'alpha')], review: { comments: [comment] } });
    expect(activities(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_ERROR', message: 'no API key' });
    expect(w.reviewRecorded).not.toHaveBeenCalled();
  });

  it('shows the chips and clears submitted comments only when Pi accepts the resumed prompt', async () => {
    const dialogs: object[] = [];
    let opened: () => void = () => undefined;
    let proceed: () => void = () => undefined;
    let prompting: Promise<void> | undefined;
    const w = world(false, undefined, {
      has: () => true,
      pendingDialogs: () => [...dialogs],
      markDialogsReported: () => undefined,
      onDialogRequested: (_id: string, listener: () => void) => {
        opened = listener;
        return () => undefined;
      },
      prompt: (_id: string, _text: string, options: PromptOptions) => {
        dialogs.push({ id: 'd1', request: { method: 'confirm', title: 'Continue?' } });
        opened();
        prompting = new Promise((resolve) => {
          proceed = () => {
            accept(options);
            resolve();
          };
        });
        return prompting;
      },
      whenPromptDone: () => prompting,
      answerDialog: () => {
        dialogs.length = 0;
        proceed();
        return true;
      },
    });
    const asked = await w.run('check', { skills: [chip('skill', 'alpha')], review: { comments: [comment] } });
    expect(asked.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'interrupt' } });
    expect(activities(asked)).toEqual([]);
    expect(w.reviewRecorded).not.toHaveBeenCalled();
    const resumed = await w.run('', undefined, [{ interruptId: 'd1', status: 'cancelled' }]);
    expect(activities(resumed)).toMatchObject([{ messageId: 'review:r1' }, { messageId: 'skills:s1' }]);
    expect(w.reviewRecorded.mock.calls).toEqual([['t1', [comment]]]);
    expect(resumed.at(-1)?.type).toBe('RUN_FINISHED');
  });
});

describe('PiAgent: the snapshot before a prompt', () => {
  it('hands pi the prompt only once `beforePrompt` is done', async () => {
    let taken!: (go: boolean) => void;
    const w = world(false, () => new Promise<boolean>((resolve) => (taken = resolve)));
    const events = w.run('hello', undefined);
    await vi.waitFor(() => expect(taken).toBeDefined());
    expect(w.prompts).toEqual([]);
    taken(true);
    await events;
    expect(w.prompts).toEqual(['hello']);
  });

  it('never hands pi the prompt when the run was stopped meanwhile, and ends it as aborted', async () => {
    const w = world(false, async () => false);
    const events = await w.run('hello', undefined);
    expect(w.prompts).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED', result: { aborted: true } });
  });

  it('asks `beforePrompt` only after the chips are loaded, so a stop during the loading counts', async () => {
    const steps: string[] = [];
    const before = async () => {
      steps.push('beforePrompt');
      return true;
    };
    const chipResources = async () => {
      steps.push('chips');
      return resources;
    };
    await world(false, before, { chipResources }).run('hello', { skills: [chip('skill', 'alpha')] });
    expect(steps).toEqual(['chips', 'beforePrompt']);
  });

  it('queues a message for a running pi without waiting for a snapshot', async () => {
    const before = vi.fn(async () => true);
    const w = world(true, before);
    await w.run('also this', { streamingBehavior: 'followUp' });
    expect(w.queued).toEqual(['also this']);
    expect(before).not.toHaveBeenCalled();
  });
});

describe('PiAgent: a prompt that branches', () => {
  it('shows the submitted message exactly once, from the moment pi wrote it and through the answer', async () => {
    const w = branchWorld();
    const events = await w.run({ skills: [chip('skill', 'alpha')], review: { comments: [comment] } });
    expect(w.prompt.mock.calls[0][1]).toContain('<skill name="alpha"');
    expect(snapshots(events)).toMatchObject([acknowledgement]);
    expect(events.filter((e) => (e as { role?: string }).role === 'user')).toEqual([]);

    const at = (found: (e: BaseEvent) => boolean) => events.findIndex(found);
    const acknowledged = at((e) => e.type === 'MESSAGES_SNAPSHOT');
    const rows = events.flatMap((e, index) => (e.type === 'ACTIVITY_SNAPSHOT' ? [index] : []));
    expect(rows).toEqual([acknowledged + 1, acknowledged + 2]);
    expect(at((e) => e.type === 'TEXT_MESSAGE_START')).toBeGreaterThan(acknowledged);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } });
    expect(w.reviewRecorded.mock.calls).toEqual([['t1', [comment]]]);
  });

  it('does not acknowledge a branch the host cancelled, and never prompts pi', async () => {
    const w = branchWorld({ navigate: async () => ({ cancelled: true, leafId: 'e4' }) });
    const events = await w.run();
    expect(snapshots(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_ERROR', message: 'The host cancelled branching.' });
    expect(w.prompt).not.toHaveBeenCalled();
  });

  it('ends in an error, without moving the leaf, when the snapshot before the prompt fails', async () => {
    const w = branchWorld({}, undefined, async () => Promise.reject(new Error('no snapshot')));
    const events = await w.run();
    expect(snapshots(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_ERROR', message: 'no snapshot', code: 'error' });
    expect(w.navigate).not.toHaveBeenCalled();
    expect(w.prompt).not.toHaveBeenCalled();
  });

  it('leaves the leaf where it is when the chips cannot be prepared', async () => {
    const w = branchWorld({ chipResources: async () => Promise.reject(new Error('no resources')) });
    const events = await w.run({ skills: [chip('skill', 'alpha')] });
    expect(snapshots(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_ERROR', message: 'no resources' });
    expect(w.navigate).not.toHaveBeenCalled();
    expect(w.prompt).not.toHaveBeenCalled();
  });

  it('neither acknowledges a prompt pi refused nor drops its review comments', async () => {
    const w = branchWorld({ prompt: async () => Promise.reject(new Error('no API key')) });
    const events = await w.run({ review: { comments: [comment] } });
    expect(w.navigate).toHaveBeenCalledTimes(1);
    expect(snapshots(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_ERROR', message: 'no API key' });
    expect(w.reviewRecorded).not.toHaveBeenCalled();
  });

  it('ends as aborted, without prompting pi, when the run is stopped while the leaf moves', async () => {
    const stop = new AbortController();
    const navigate = async () => {
      stop.abort();
      return { cancelled: false, leafId: 'e2' };
    };
    const w = branchWorld({ navigate }, () => stop.signal);
    const events = await w.run();
    expect(w.prompt).not.toHaveBeenCalled();
    expect(snapshots(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED', result: { aborted: true } });
  });

  it('ends as aborted when the session drops a prompt that was stopped on its way to pi', async () => {
    const stop = new AbortController();
    const prompt = async () => {
      stop.abort();
      throw new Error('The prompt was stopped before pi took it.');
    };
    const events = await branchWorld({ prompt }, () => stop.signal).run();
    expect(snapshots(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED', result: { aborted: true } });
  });

  it('acknowledges a prompt an extension handled without a message, and shows no chips under it', async () => {
    const prompt = async (_id: string, _text: string, options: PromptOptions) => options.onAccepted?.({});
    const w = branchWorld({ prompt });
    const events = await w.run({ skills: [chip('skill', 'alpha')], review: { comments: [comment] } });
    expect(snapshots(events)).toMatchObject([acknowledgement]);
    expect(activities(events)).toEqual([]);
    expect(w.reviewRecorded).toHaveBeenCalledTimes(1);
    expect(events.at(-1)?.type).toBe('RUN_FINISHED');
  });

  it('acknowledges a prompt an extension asks about before pi writes it', async () => {
    const dialogs: object[] = [];
    let opened: () => void = () => undefined;
    const events = await branchWorld({
      pendingDialogs: () => dialogs,
      markDialogsReported: () => undefined,
      onDialogRequested: (_id: string, listener: () => void) => {
        opened = listener;
        return () => undefined;
      },
      prompt: () => {
        dialogs.push({ id: 'd1', request: { method: 'confirm', title: 'Continue?' } });
        opened();
        return new Promise<void>(() => undefined);
      },
    }).run();
    expect(snapshots(events)).toMatchObject([acknowledgement]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'interrupt' } });
  });
});

describe('PiAgent: the receipt for an ordinary prompt', () => {
  it('names the message once pi wrote it, before the rows drawn under it and the answer', async () => {
    const w = branchWorld();
    const events = await w.send({ skills: [chip('skill', 'alpha')], review: { comments: [comment] } });
    expect(w.navigate).not.toHaveBeenCalled();
    expect(receipts(events)).toMatchObject([receipt]);
    expect(snapshots(events)).toEqual([]);

    const named = events.indexOf(receipts(events)[0]);
    const rows = events.flatMap((e, index) => (e.type === 'ACTIVITY_SNAPSHOT' ? [index] : []));
    expect(rows).toEqual([named + 1, named + 2]);
    expect(events.findIndex((e) => e.type === 'TEXT_MESSAGE_START')).toBeGreaterThan(named);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } });
  });

  it('names a message that an extension handled itself', async () => {
    const prompt = async (_id: string, _text: string, options: PromptOptions) => options.onAccepted?.({});
    const events = await world(false, undefined, { prompt }).run('check', undefined);
    expect(receipts(events)).toMatchObject([receipt]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'success' } });
  });

  it('names a message that an extension asks about before pi writes it', async () => {
    const dialogs: object[] = [];
    let opened: () => void = () => undefined;
    const events = await world(false, undefined, {
      pendingDialogs: () => dialogs,
      markDialogsReported: () => undefined,
      onDialogRequested: (_id: string, listener: () => void) => {
        opened = listener;
        return () => undefined;
      },
      prompt: () => {
        dialogs.push({ id: 'd1', request: { method: 'confirm', title: 'Continue?' } });
        opened();
        return new Promise<void>(() => undefined);
      },
    }).run('check', undefined);
    expect(receipts(events)).toMatchObject([receipt]);
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'interrupt' } });
  });

  it.each(['steer', 'followUp'])('names a message that pi queued (%s)', async (streamingBehavior) => {
    const w = world(true);
    const events = await w.run('and this', { streamingBehavior });
    expect(w.queued).toEqual(['and this']);
    expect(events.map((e) => e.type)).toEqual(['RUN_STARTED', 'CUSTOM', 'RUN_FINISHED']);
    expect(receipts(events)).toMatchObject([receipt]);
  });

  it.each([
    { name: 'pi refused', overrides: { prompt: async () => Promise.reject(new Error('no API key')) } },
    { name: 'pi could not queue', streaming: true, overrides: { steer: async () => Promise.reject(new Error('full')) } },
    { name: 'was stopped before pi got it', beforePrompt: async () => false },
  ])('names no message that $name', async ({ streaming, beforePrompt, overrides }) => {
    const w = world(streaming, beforePrompt, overrides);
    const events = await w.run('check', streaming ? { streamingBehavior: 'steer' } : undefined);
    expect(receipts(events)).toEqual([]);
    expect(events.at(-1)?.type).toMatch(/RUN_ERROR|RUN_FINISHED/);
    expect(events.at(-1)).not.toMatchObject({ outcome: { type: 'success' } });
  });
});

describe('PiSessionService.prompt: what a prompt records, with the real SDK', () => {
  it('writes the entries right before the message of a turn, none for a handled prompt, and sends nothing after a stop', async () => {
    const base = mkdtempSync(join(tmpdir(), 'pk-prompt-entries-'));
    const agent = join(base, 'agent');
    mkdirSync(join(agent, 'extensions'), { recursive: true });
    writeFileSync(
      join(agent, 'extensions', 'input.ts'),
      `export default function (pi) {
        pi.on('input', async (event, ctx) => {
          if (event.text === 'handle this') return { action: 'handled' };
          if (event.text === 'ask first') await ctx.ui.confirm('Continue?', 'Really?');
          return { action: 'continue' };
        });
      }\n`,
    );
    const model = await startFakeModel({ answer: () => 'Done.' });
    const local = {
      baseUrl: model.url,
      api: 'openai-completions',
      apiKey: 'computer-key',
      models: [{ id: 'local-model', contextWindow: 8192 }],
    };
    writeFileSync(join(agent, 'models.json'), JSON.stringify({ providers: { local } }));
    writeFileSync(
      join(agent, 'settings.json'),
      JSON.stringify({ defaultProvider: 'local', defaultModel: 'local-model' }),
    );
    vi.stubEnv('PI_CODING_AGENT_DIR', agent);
    vi.stubEnv('PI_OFFLINE', '1');
    const sessions = new PiSessionService(
      new TrustService(),
      new PiPluginService(),
      { refreshCatalog: async () => undefined } as unknown as LiteLlmService,
      ThreadProtectionTesting.bypass(),
    );
    const id = randomUUID();
    const recorded = () =>
      sessions.branch(id).entries.flatMap((entry) => {
        const kind = entry.type === 'custom' ? entry['customType'] : (entry['message'] as { role?: string })?.role;
        return ['pi-kit.review', 'pi-kit.skills', 'user'].includes(String(kind)) ? [kind] : [];
      });
    try {
      await sessions.open(id, { cwd: base });
      const onAccepted = vi.fn();
      const options: PromptOptions = {
        review: { comments: [comment] } as ReviewBatch,
        skills: { chips: [chip('skill', 'alpha')], text: 'typed' },
        onAccepted,
      };
      await sessions.prompt(id, 'handle this', options);
      expect(onAccepted.mock.calls).toEqual([[{}]]);
      expect(recorded()).toEqual([]);

      await sessions.prompt(id, 'start', options);
      expect(onAccepted).toHaveBeenLastCalledWith({ review: expect.any(String), skills: expect.any(String) });
      expect(recorded()).toEqual(['pi-kit.review', 'pi-kit.skills', 'user']);
      expect(model.requests).toHaveLength(1);

      // pi is still in its preflight while the extension asks, where its own abort is forgotten once the turn starts.
      const asking = sessions.prompt(id, 'ask first');
      await vi.waitFor(() => expect(sessions.pendingDialogs(id)).toHaveLength(1));
      await sessions.abort(id);
      await asking;
      expect(model.requests).toHaveLength(1);
    } finally {
      sessions.onModuleDestroy();
      await model.stop();
      vi.unstubAllEnvs();
      rmSync(base, { recursive: true, force: true });
    }
  }, 15_000);
});
