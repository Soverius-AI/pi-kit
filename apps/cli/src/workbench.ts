import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Image, matchesKey, truncateToWidth, type SelectItem, type TUI } from '@earendil-works/pi-tui';
import {
  type MobileDeviceInput,
  type RoomTaskQuestion,
  type RoomTaskAnswer,
  type ThreadDetail,
  browserAction,
  browserState,
  learnApprove,
  learnDiscard,
  learnPending,
  learnPlan,
  learnRequest,
  learnStart,
  learnStop,
  learnWorkspace,
  learnedSkillsGet,
  learnedSkillsList,
  learnedSkillsSave,
  learnedSkillsReverify,
  learnedSkillsRetire,
  learnedSkillsUnretire,
  mobileDevicesStateState,
  mobileDevicesStateSet,
  mobileDevicesList,
  mobileDevicesBoot,
  mobileDevicesRelease,
  mobileDevicesInput,
  mobileDevicesScreenshot,
  appSettingsSettings,
  appSettingsSetSetting,
  roomsHosted,
  roomsCreate,
  roomsDetail,
  roomsPost,
  roomsAnswerLead,
  roomsAnswer,
  roomsStop,
  roomsIntegrate,
  roomsApprove,
  roomsDecline,
  transcribeRecording,
  transcribeStatus,
  transcribeDownload,
} from '@pi-kit/api/generated';
import { ROOMS_SETTING_KEY, PreviewUrlSchema } from '@pi-kit/protocol';
import { overlay, promptLine } from './viewer.ts';

export function externalEdit(tui: TUI, text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-kit-editor-'));
  try {
    const file = join(dir, 'draft.md');
    writeFileSync(file, text, { mode: 0o600 });
    const program = process.env['VISUAL'] || process.env['EDITOR'] || (process.platform === 'win32' ? 'notepad' : 'vi');
    const [executable, ...flags] = existsSync(program) ? [program] : program.trim().split(/\s+/);
    tui.stop();
    try {
      const result = spawnSync(executable, [...flags, file], { stdio: 'inherit' });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error('Editor exited without success.');
      return readFileSync(file, 'utf8');
    } finally {
      tui.start();
      tui.requestRender(true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function record(tui: TUI, signal: AbortSignal) {
  const device = process.env['PI_KIT_CONSOLE_MIC'];
  if (process.platform === 'win32' && !device)
    throw new Error('Set PI_KIT_CONSOLE_MIC to the DirectShow microphone name or use /voice <audio file>.');
  const input =
    process.platform === 'darwin'
      ? ['avfoundation', ':0']
      : process.platform === 'win32'
        ? ['dshow', 'audio=' + device]
        : ['pulse', 'default'];
  return overlay<Buffer>(tui, signal, (close) => {
    const mic = spawn(
      'ffmpeg',
      ['-v', 'error', '-f', input[0], '-i', input[1], '-t', '60', '-ac', '1', '-ar', '16000', '-f', 'wav', 'pipe:1'],
      { stdio: ['pipe', 'pipe', 'ignore'] },
    );
    const chunks: Buffer[] = [];
    const stop = () => {
      mic.kill('SIGKILL');
      close();
    };
    const timer = setTimeout(stop, 65000);
    signal.addEventListener('abort', stop, { once: true });
    mic.stdin.on('error', () => undefined);
    mic.on('error', () => close(Buffer.alloc(0)));
    mic.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    mic.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      close(code === 0 ? Buffer.concat(chunks) : Buffer.alloc(0));
    });
    return {
      invalidate: () => undefined,
      render: (w) => [truncateToWidth('Recording up to 60s · Enter finish · Esc discard', w)],
      handleInput: (key) => {
        if (matchesKey(key, 'enter')) mic.stdin.end('q');
        else if (matchesKey(key, 'escape') || matchesKey(key, 'ctrl+c')) stop();
      },
    };
  });
}

interface Workbench {
  tui: TUI;
  target: { auth: string; baseUrl: string; signal: AbortSignal; throwOnError: true };
  id: string;
  folder: string;
  remote: boolean;
  preview: string;
  select: (title: string, items: SelectItem[]) => Promise<string | undefined>;
  options: (title: string, labels: string[]) => Promise<string | undefined>;
  confirm: (title: string) => Promise<boolean>;
  view: (title: string, lines: string[]) => Promise<void>;
  show: (s: string) => string;
  say: (s: string) => void;
  open: (t: ThreadDetail) => Promise<void>;
  stageText: (s: string) => void;
  desktop: () => Promise<void>;
}

/** Interactive clients use the same generated service requests as the desktop stores. */
export async function workbench(
  command: string,
  arg: string,
  {
    tui,
    target,
    id,
    folder,
    remote,
    preview,
    select,
    options,
    confirm,
    view,
    show,
    say,
    open,
    stageText,
    desktop,
  }: Workbench,
) {
  const { signal } = target;
  const req = { ...target, path: { id } };
  const ask = (label: string, initial = '') => promptLine(tui, signal, show(label), initial);
  const picture = async (data: string, mime: string) => {
    if (!/^[a-zA-Z0-9+/]+=*$/.test(data) || data.length > 24 * 1024 * 1024)
      throw new Error('Invalid or oversized screenshot.');
    const image = new Image(
      data,
      mime,
      { fallbackColor: (s) => s },
      { maxHeightCells: Math.max(1, process.stdout.rows - 4), maxWidthCells: process.stdout.columns - 4 },
    );
    await overlay(tui, signal, (close) => ({
      render: (w) => [...image.render(w), truncateToWidth('Any key to close · /open for desktop', w)],
      invalidate: () => image.invalidate(),
      handleInput: () => close(),
    }));
  };
  if (command === '/voice') {
    const status = (await transcribeStatus(target)).data;
    if (arg === 'status') return say(status.engine + ' · ' + status.model.state + ' · ' + status.note);
    if (status.model.state === 'missing' || status.model.state === 'error') {
      if (await confirm('Download ' + status.model.name + ' for local transcription?'))
        await transcribeDownload({ ...target, body: { accept: true } });
      return say('Run /voice status to check the model.');
    }
    if (status.model.state === 'downloading') return say('Voice model downloading · /voice status');
    const path = arg ? resolve(folder, arg) : undefined;
    if (path && (!statSync(path).isFile() || statSync(path).size > 25 * 1024 * 1024))
      throw new Error('Choose an audio file up to 25 MiB.');
    if (
      !(await confirm(
        path ? 'Transcribe ' + path + ' locally?' : 'Record from the default microphone for up to 60 seconds?',
      ))
    )
      return;
    const bytes = path ? readFileSync(path) : await record(tui, signal);
    if (!bytes) return;
    if (!bytes.length) throw new Error('Check ffmpeg and microphone access, or use /voice <audio file>.');
    const { data } = await transcribeRecording({
      ...target,
      body: new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }),
    });
    if (data.text) stageText(data.text);
    return say(data.text ? 'Transcript added to draft' : 'No speech detected.');
  }
  if (command === '/learn') {
    const source = arg === 'pending' ? undefined : id;
    const list = (await learnPending(target)).data.filter((d) => !source || d.threadId === source);
    const key = await select('Learn from thread', [
      ...list.map((d) => ({
        label: d.name,
        value: d.id,
        description: d.verification?.result ?? d.verification?.state,
      })),
      { label: 'Open learning workspace', value: 'workspace' },
      { label: 'Generate a skill draft', value: 'generate' },
    ]);
    if (!key) return;
    if (key === 'workspace') return open((await learnWorkspace(req)).data);
    let draft = list.find((d) => d.id === key);
    if (key === 'generate') {
      if (!(await confirm('Ask the model to draft a skill from this thread?'))) return;
      let result = (await learnRequest({ ...req, body: {} })).data;
      if (result.status === 'consent') {
        if (!(await confirm(result.message || 'Send thread context to ' + result.model + '?'))) return;
        result = (await learnRequest({ ...req, body: { consent: true } })).data;
      }
      draft = result.draft;
      if (!draft) return say(result.message || 'Draft unavailable.');
    }
    if (!draft) return;
    const ref = { ...target, path: { id: draft.id } };
    let text = draft.text;
    for (;;) {
      const choice = await options(
        draft.name + ' · ' + (draft.verification?.result ?? draft.verification?.state ?? 'draft'),
        [
          'Read',
          'Edit',
          ...(draft.verification ? ['Verification report'] : []),
          ...(draft.verification?.state === 'running' ? ['Stop verification'] : ['Verify', 'Approve', 'Discard']),
          'Close',
        ],
      );
      if (!choice || choice === 'Close') return;
      if (choice === 'Read') await view(draft.name, text.split('\n'));
      if (choice === 'Edit') text = externalEdit(tui, text);
      if (choice === 'Verification report')
        await view('Verification', JSON.stringify(draft.verification ?? 'Not verified', null, 2).split('\n'));
      if (choice === 'Stop verification' && (await confirm('Stop verification?'))) {
        await learnStop(ref);
        return say('Verification stopped');
      }
      if (choice === 'Verify') {
        const plan = (await learnPlan(ref)).data;
        if (!plan.canVerify || plan.busy) return say(plan.reason || 'Verification unavailable');
        if (
          await confirm(
            'Run ' + plan.model + ' and checks in a worktree? ' + plan.checks.map((c) => c.command).join(' · '),
          )
        ) {
          await learnStart({ ...ref, body: { name: draft.name, text } });
          return say('Verification started · /learn to inspect results');
        }
      }
      if (choice === 'Approve') {
        const name = await ask('Skill name', draft.name);
        if (!name) return;
        const scope = await options('Install skill for', ['project', 'user']);
        if ((scope === 'project' || scope === 'user') && (await confirm('Install ' + name + ' for ' + scope + '?'))) {
          const result = await learnApprove({ ...ref, body: { name, text, scope } });
          return say('Saved ' + result.data.path);
        }
      }
      if (choice === 'Discard' && (await confirm('Discard ' + draft.name + '?'))) {
        await learnDiscard(ref);
        return say('Discarded draft');
      }
    }
  }
  if (command === '/learned') {
    const list = (await learnedSkillsList(target)).data;
    if (!list.length) return say('No learned skills · /learn');
    const key = await select(
      'Learned skills',
      list.map((s) => ({ value: s.id, label: s.name, description: s.retiredAt ? 'retired' : s.scope })),
    );
    if (!key) return;
    const ref = { ...target, path: { id: key } };
    const skill = (await learnedSkillsGet(ref)).data;
    const choice = await options(skill.name, ['Read', 'Edit', 'Reverify', skill.retiredAt ? 'Restore' : 'Retire']);
    if (!choice) return;
    if (choice === 'Read') return view(skill.name, skill.text.split('\n'));
    const text = choice === 'Edit' ? externalEdit(tui, skill.text) : '';
    if (!(await confirm(choice + ' ' + skill.name + '?'))) return;
    if (choice === 'Edit') await learnedSkillsSave({ ...ref, body: { text } });
    if (choice === 'Reverify') await learnedSkillsReverify(ref);
    if (choice === 'Retire') await learnedSkillsRetire(ref);
    if (choice === 'Restore') await learnedSkillsUnretire(ref);
    return say('Updated ' + skill.name);
  }
  if (command === '/rooms') {
    if (!remote && (await appSettingsSettings(target)).data[ROOMS_SETTING_KEY] !== true) {
      if (!(await confirm('Enable Rooms on this machine?'))) return;
      await appSettingsSetSetting({ ...target, path: { key: ROOMS_SETTING_KEY }, body: { value: true } });
    }
    const rooms = (await roomsHosted(target)).data;
    let roomId = await select('Rooms on this machine', [
      ...rooms.map((r) => ({ value: r.id, label: r.title, description: r.waiting + ' waiting' })),
      { value: 'new', label: 'Create from thread' },
    ]);
    if (!roomId) return;
    if (roomId === 'new') {
      const title = await ask('Room title');
      if (!title) return;
      const summary = await ask('Room objective');
      if (!summary || !(await confirm('Create ' + title + ' from this thread?'))) return;
      roomId = (await roomsCreate({ ...target, body: { threadId: id, title, summary } })).data.id;
    }
    const room = { ...target, path: { roomId } };
    const answer = async (questions: RoomTaskQuestion[]) => {
      const answers: RoomTaskAnswer['answers'] = [];
      for (const q of questions) {
        const label = q.title + ' ' + (q.message ?? '');
        const value =
          q.method === 'confirm'
            ? await options(label, ['No', 'Yes'])
            : q.options?.length
              ? await options(label, q.options)
              : await ask(label);
        if (!value) return;
        answers.push(q.method === 'confirm' ? { id: q.id, confirmed: value === 'Yes' } : { id: q.id, value });
      }
      return { answers };
    };
    for (;;) {
      const r = (await roomsDetail(room)).data;
      const op = await select(r.room.title, [
        { value: 'log', label: 'Conversation · ' + r.events.length },
        { value: 'post', label: 'Post a message' },
        ...(r.leadQuestions.length ? [{ value: 'answer', label: 'Answer lead' }] : []),
        ...r.tasks.map((t, i) => ({ value: String(i), label: t.title, description: t.state })),
      ]);
      if (!op) return;
      if (op === 'log') {
        await view(r.room.title, [r.summary, ...r.events.map((e) => e.actor + ' · ' + e.text)]);
        continue;
      }
      if (op === 'post') {
        const text = await ask('Message to ' + r.room.title);
        if (!text) continue;
        const route = await options('Send to ' + r.room.title + '?', ['Cancel', 'Post only', 'Ask lead']);
        if (route === 'Ask lead' || route === 'Post only')
          await roomsPost({ ...room, body: { text, route: route === 'Ask lead' ? 'lead' : 'none' } });
        continue;
      }
      if (op === 'answer') {
        const body = await answer(r.leadQuestions);
        if (body) await roomsAnswerLead({ ...room, body });
        continue;
      }
      const task = r.tasks[Number(op)];
      const ref = { ...target, path: { roomId, taskId: task.id } };
      const choice = await options(task.title + ' · ' + task.state, [
        'Details',
        ...(task.questions.length ? ['Answer'] : []),
        ...(task.state === 'proposed' ? ['Approve', 'Decline'] : []),
        ...(task.state === 'running' ? ['Stop'] : []),
        ...(task.state === 'submitted' ? ['Integrate'] : []),
      ]);
      if (!choice) return;
      if (choice === 'Details') {
        await view(task.title, [task.brief, task.acceptance, task.report ?? '']);
        continue;
      }
      if (choice === 'Answer') {
        const body = await answer(task.questions);
        if (body) await roomsAnswer({ ...ref, body });
        continue;
      }
      if (!(await confirm(choice + ' ' + task.title + '?'))) continue;
      if (choice === 'Approve') await roomsApprove({ ...ref, body: {} });
      if (choice === 'Decline') await roomsDecline(ref);
      if (choice === 'Stop') await roomsStop(ref);
      if (choice === 'Integrate') await roomsIntegrate(ref);
    }
  }
  if (command === '/devices') {
    const state = (await mobileDevicesStateState(target)).data;
    if (!state.enabled) {
      if (remote) return say('Enable and share devices on the selected machine first.');
      if (await confirm('Enable mobile devices and download the runtime?'))
        await mobileDevicesStateSet({ ...target, body: { enabled: true } });
      return;
    }
    const devices = (await mobileDevicesList(target)).data;
    if (!devices.length) return say('No devices available.');
    const device = await select(
      'Mobile devices',
      devices.map((d) => ({ value: d.id, label: d.name, description: d.platform + ' · ' + d.status })),
    );
    if (!device) return;
    const ref = { ...target, path: { id: device } };
    for (;;) {
      const op = await options('Device · ' + device, [
        'Screenshot',
        'Boot',
        'Tap',
        'Type',
        'Rotate',
        'Home',
        'Release',
      ]);
      if (!op) return;
      if (op === 'Screenshot') {
        const { data } = await mobileDevicesScreenshot({ ...ref, query: { format: 'png' } });
        await picture(data.data, data.mime);
        continue;
      }
      if (op === 'Boot') {
        await mobileDevicesBoot(ref);
        continue;
      }
      if (op === 'Release') {
        if (await confirm('Release this device?')) await mobileDevicesRelease(ref);
        return;
      }
      let events: MobileDeviceInput[];
      if (op === 'Tap') {
        const point = await ask('Fractional x y · 0 to 1');
        if (!point) return;
        const [x, y] = point.split(/\s+/).map(Number);
        if (![x, y].every((n) => n >= 0 && n <= 1)) throw new Error('Use two fractions, e.g. 0.4 0.7');
        events = [
          { kind: 'touch', phase: 'start', x, y },
          { kind: 'touch', phase: 'end', x, y },
        ];
      } else if (op === 'Type') {
        const text = await ask('Type on device');
        if (!text) return;
        events = [{ kind: 'text', text }];
      } else events = [op === 'Rotate' ? { kind: 'rotate', direction: 'clockwise' } : { kind: 'button', name: 'home' }];
      await mobileDevicesInput({ ...ref, body: { events } });
    }
  }
  function pageUrl(value: string) {
    const checked = PreviewUrlSchema.safeParse(value);
    if (!checked.success) throw new Error('Enter an HTTP(S) URL without embedded credentials.');
    return checked.data;
  }
  const state = (await browserState(req)).data;
  if (!state.available) return desktop();
  let url = command === '/preview' ? preview : arg;
  if (url) {
    url = pageUrl(url);
    if (!(await confirm('Navigate the thread browser to ' + url + '?'))) return;
    await browserAction({ ...req, body: { action: 'navigate', url } });
  }
  for (;;) {
    const op = await options('Thread browser', [
      'snapshot',
      'screenshot',
      'console',
      'navigate',
      'click',
      'fill',
      'back',
      'forward',
      'reload',
      'Desktop',
    ]);
    if (!op) return;
    if (op === 'Desktop') return desktop();
    if (op === 'navigate') {
      const value = await ask('Page URL');
      if (!value) return;
      await browserAction({ ...req, body: { action: 'navigate', url: pageUrl(value) } });
      continue;
    }
    if (op === 'click' || op === 'fill') {
      const ref = await ask('Element ref from snapshot');
      if (!ref) return;
      const text = op === 'fill' ? await ask('Field value') : undefined;
      if (op === 'fill' && !text) return;
      if (await confirm(op + ' ' + ref + '?')) await browserAction({ ...req, body: { action: op, ref, text } });
      continue;
    }
    if (
      op !== 'snapshot' &&
      op !== 'screenshot' &&
      op !== 'console' &&
      op !== 'back' &&
      op !== 'forward' &&
      op !== 'reload'
    )
      return;
    const { data } = await browserAction({ ...req, body: { action: op, format: 'png' } });
    if (data.screenshot) await picture(data.screenshot.data, data.screenshot.mimeType);
    if (data.text || data.logs)
      await view(data.state.title, data.text?.split('\n') ?? data.logs?.map((l) => l.level + ' · ' + l.message) ?? []);
  }
}
