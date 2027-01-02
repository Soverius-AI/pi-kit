// Run after building cli, desktop (the service host) and backend. A real PTY and a scratch service, no provider account.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import pty from 'node-pty';
import { createWorld, root } from '../e2e/support/env.mjs';
import { startFakeModel, userTextOf } from '../e2e/support/fake-model.mjs';

const model = await startFakeModel({
  answer: (body) => {
    const prompt = userTextOf(body);
    if (prompt.includes('Side question: Inspect workspace')) {
      if (
        JSON.stringify(body).includes('Made by the service') &&
        JSON.stringify(body).includes('File unavailable') &&
        'messages' in body &&
        Array.isArray(body.messages) &&
        body.messages.at(-1)?.role === 'tool'
      )
        return 'Read via side tools';
      return { toolCalls: ['proof.txt', '.env'].map((value) => ({ name: 'read', arguments: { value } })) };
    }
    if (prompt.includes('Side question: Check the result')) return 'Temporary answer only';
    if (prompt === 'make a file') writeFileSync(join(world.project, 'concurrent.txt'), 'unrelated');
    if (prompt === 'queue') return { text: 'Testing queue', chunkSize: 1, chunkMs: 120 };
    if (prompt === 'tall') return Array.from({ length: 85 }, (_, i) => 'virtual-' + i + '\n').join('\n');
    if (prompt === 'after restart') return 'Recovered session';
    if (prompt === 'slow') return { text: 'slowly working', chunkSize: 1, chunkMs: 300 };
    if (
      prompt === 'make a file' &&
      'messages' in body &&
      Array.isArray(body.messages) &&
      body.messages.at(-1)?.role === 'user'
    )
      return { toolCalls: [{ name: 'write', arguments: { path: 'proof.txt', content: 'Made by the service' } }] };
    return prompt === 'make a file' ? 'Finished writing' : 'Hello from the fixture';
  },
});
const world = createWorld({ offline: true });
const file = join(world.agent, 'models.json');
const models = JSON.parse(readFileSync(file, 'utf8'));
models.providers['llama-swap'].baseUrl = model.url;
models.providers['llama-swap'].models[0].input = ['text', 'image'];
models.providers['llama-swap'].models[0].reasoning = true;
writeFileSync(file, JSON.stringify(models));
const cli = join(root, 'dist/apps/cli/pi-kit.cjs');
const env = { ...process.env, ...world.env, PI_KIT_SMOKE: '1', TERM: 'xterm-256color' };
const serve = () => spawn(process.execPath, [cli, 'serve'], { env, stdio: 'ignore' });
let service = serve();
async function shutdown() {
  if (service.exitCode === null && service.signalCode === null) {
    const done = once(service, 'exit');
    service.kill();
    await done;
  }
}

// Exercise the documented non-TypeScript wire sequence with the fixture host.
async function backend() {
  const host = JSON.parse(readFileSync(join(world.data, 'service.json'), 'utf8'));
  const socket = createConnection(host.socket as string);
  const responses = createInterface({ input: socket });
  try {
    socket.write(
      JSON.stringify({ t: 'hello', token: host.token }) +
        '\n' +
        JSON.stringify({ t: 'call', id: 1, method: 'backend' }) +
        '\n',
    );
    for await (const line of responses) {
      const frame = JSON.parse(line);
      if (frame.id !== 1) continue;
      const { url, token } = frame.result;
      return { url, token };
    }
    throw new Error('Missing backend endpoint.');
  } finally {
    responses.close();
    socket.destroy();
  }
}
async function replay(threadId: string) {
  const { url, token } = await backend();
  const res = await fetch(url + '/api/copilotkit/agent/pi/connect', {
    method: 'POST',
    signal: AbortSignal.timeout(6000),
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'x-pi-kit-hydrate': '1',
    },
    body: JSON.stringify({
      threadId,
      runId: crypto.randomUUID(),
      messages: [],
      state: {},
      context: [],
      tools: [],
      forwardedProps: {},
    }),
  });
  assert.equal(res.status, 200);
  return (await res.text())
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5)));
}
let terminal: pty.IPty | undefined,
  observer: pty.IPty | undefined,
  output = '';
async function waitFor(check: () => boolean, label: string) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await sleep(50);
  }
  throw new Error('Missing ' + label + '\n' + output.slice(-2200));
}
const open = (...args: string[]) =>
  pty.spawn(process.execPath, [cli, 'console', ...args], { env, cwd: world.project, cols: 130, rows: 42 });
function start(...args: string[]) {
  output = '';
  terminal = open(...args);
  terminal.onData((chunk) => (output += stripVTControlCharacters(chunk)));
}
function send(text: string) {
  assert.ok(terminal);
  output = '';
  terminal.write(text + '\r');
}
const see = (text: string) => waitFor(() => output.includes(text), text);
async function quit() {
  const active = terminal;
  assert.ok(active);
  const end = new Promise<{ exitCode: number }>((resolve) => active.onExit(resolve));
  send('/quit');
  assert.equal((await end).exitCode, 0);
  terminal = undefined;
}
try {
  const list = () =>
    execFileSync(process.execPath, [cli, 'console', '--list'], { env, encoding: 'utf8', stdio: 'pipe' });
  await waitFor(() => {
    try {
      list();
      return true;
    } catch {
      return false;
    }
  }, 'healthy backend');
  start();
  await see('ready');
  await see('/resume   /machine   /help');
  terminal?.resize(34, 24);
  await see('>_ pi-kit');
  terminal?.resize(130, 42);
  send('/trust once');
  await see('Project trusted');
  send('hello');
  await see('Hello from the fixture');
  await see('ready');
  const id = list().split(' ')[0];
  assert.ok(id);
  const events = await replay(id);
  const transcript = events.map((e) => e.name ?? e.type);
  assert.deepEqual(transcript, ['pi.replay', 'RUN_STARTED', 'pi.thread.hydrate', 'RUN_FINISHED']);
  assert.equal(events[2].value.messages[1].content, 'Hello from the fixture');
  assert.equal(events[2].metadata.piKitReplayCursor, events[3].metadata.piKitReplayCursor);
  assert.equal(events[3].outcome.type, 'success');

  async function checkPanel(cmd: string, label: string) {
    send(cmd);
    await see(label);
    output = '';
    terminal?.write('\x1b');
    await sleep(130);
  }
  const prompts = model.requests.length;
  for (const [cmd, label] of [
    ['/theme', 'Terminal accent'],
    ['/keys editor', 'Editor and list bindings'],
    ['/tree raw', 'Raw session entries'],
    ['/palette', 'Command palette'],
    ['/tabs', 'Session tabs'],
    ['/engine', 'Engine ·'],
    ['/edit', 'Edit and branch'],
    ['/feedback', 'Rate response'],
    ['/project', 'Projects'],
    ['/copy select', 'Copy message'],
    ['/tree', 'Session tree'],
    ['/turns', 'Jump to turn'],
    ['/model', 'Select model'],
    ['/thinking', 'Thinking ·'],
    ['/cost', 'Cost ·'],
    ['/context', 'Context ·'],
    ['/session', 'Session'],
    ['/settings', 'Settings ·'],
    ['/hotkeys', 'Keyboard shortcuts'],
    ['/scoped-models', 'Toggle pinned model'],
    ['/resume', 'Resume thread'],
    ['/setup', 'Setup'],
    ['/learn', 'Learn from thread'],
    ['/rooms', 'Enable Rooms on this machine?'],
    ['/conflicts', 'Shared workspace'],
    ['/artifacts', 'Artifacts'],
    ['/debug', 'Console diagnostics'],
  ])
    await checkPanel(cmd, label);
  send('/stash save staged prompt');
  await see('Stash updated');
  await checkPanel('/stash', 'Restore prompt');
  send('/verbosity compact');
  await see('Transcript · compact');
  send('/verbosity normal');
  await see('Transcript · normal');
  send('/keys ctrl+b,c /copy select');
  await see('Updated shortcuts');
  send('/theme blue green cyan');
  await see('Theme · blue green cyan');
  send('/keys ctrl+b,d /tabs');
  await see('Updated shortcuts');
  terminal?.write('\x1b[98;5u');
  await see('ctrl+b …');
  terminal?.write('\x1b[98;5:3u\x1b[100;1u');
  await see('Session tabs');
  terminal?.write('\x1b');
  await sleep(170);
  send('/stash drop 1');
  await sleep(180);
  send('/stash');
  await see('Empty stash');
  send('/keys ctrl+m /changes');
  await see('Invalid or reserved console shortcut');
  send('/keys ctrl+y /changes');
  await see('Updated shortcuts');
  terminal?.write('\x19');
  await see('No changed files');
  send('/keys reset');
  await see('Restore default console shortcuts?');
  terminal?.write('Confirm\r');
  await see('Updated shortcuts');
  // The service host enforces production mode, so cancel at consent and never fetch a real speech model.
  send('/voice status');
  await see('missing');
  await checkPanel('/voice', 'Download Whistle');
  send('/pin on');
  await see('Thread pinned');
  send('/pin off');
  await see('Thread unpinned');
  send('/protection');
  await see('/protection sandboxed');
  send('/share');
  await see('Out of scope');
  send('/this-is-not-a-command');
  await see('/literal');
  send('/name Scratch');
  await see('Renamed');
  send('/resume');
  await see('Resume thread');
  terminal?.write('\x05');
  await see('Rename thread');
  output = '';
  terminal?.write('Updated\r');
  await see('Resume thread');
  terminal?.write('\x1b');
  await sleep(160);
  await checkPanel('/archive', 'Archive ScratchUpdated');
  send('/reload');
  await see('Reloaded');
  send('/queue');
  await see('Queue empty');
  send('/stats');
  await see('tokens');
  assert.equal(model.requests.length, prompts, 'actions cannot reach model');
  assert.ok(list().includes('Scratch'));
  const unrelated = join(world.project, 'keep.txt');
  writeFileSync(unrelated, 'keep this edit');
  send('/hitl-confirm');
  await see('Publish the release?');
  await checkPanel('/diff keep.txt', 'keep this edit');
  await checkPanel('/files keep', 'Files · keep');
  await quit();
  start('--continue');
  await see('Hello from the fixture');
  await see('Publish the release?');
  send('/answer yes');
  await see('ready');
  assert.equal(JSON.parse(readFileSync(world.env.PK_HITL_LOG, 'utf8').trim()).answer, true);
  send('/hitl-select');
  await see('Pick a deploy target');
  send('/answer 9');
  await see('Choose one');
  send('/answer 3');
  await see('ready');
  assert.match(readFileSync(world.env.PK_HITL_LOG, 'utf8'), /canary/);
  send('!echo $((50+7))');
  await see('57');
  await see('ready');
  send('/stats');
  await see('tokens');
  let mirrored = '';
  observer = open('--resume', id);
  observer.onData((chunk) => (mirrored += stripVTControlCharacters(chunk)));
  await waitFor(() => mirrored.includes('ready'), 'second client to join');
  send('!sleep 2');
  await see('shell');
  observer.write('/hitl-confirm\r');
  await waitFor(() => mirrored.includes('Publish the release?'), 'observer approval');
  await see('Publish the release?');
  output = '';
  observer.write('/answer yes\r');
  await see('ready');
  mirrored = '';
  send('/hitl-confirm-short');
  await see('Still there?');
  await waitFor(() => mirrored.includes('Still there?'), 'second terminal sees same question');
  mirrored = '';
  observer.write('/answer yes\r');
  send('/answer yes');
  await see('ready');
  await waitFor(() => mirrored.includes('ready'), 'both terminals settle after concurrent answers');
  const decisions = readFileSync(world.env.PK_HITL_LOG, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    decisions.filter((d) => d.kind === 'confirm-short'),
    [{ kind: 'confirm-short', answer: true }],
  );
  send('make a file');
  await see('Finished writing');
  await see('write');
  await see('ready');
  send('/verbosity compact');
  await see('1 call · write');
  send('/verbosity normal');
  await see('Transcript · normal');
  assert.equal(readFileSync(join(world.project, 'proof.txt'), 'utf8'), 'Made by the service');
  await waitFor(() => mirrored.includes('Finished writing'), 'turn on second client');
  const proof = join(world.project, 'proof.txt');
  await checkPanel('/btw Check the result', 'Temporary answer only');
  assert.match(userTextOf(model.requests.at(-1)), /Finished writing/);
  assert.doesNotMatch(JSON.stringify(await replay(id)), /Temporary answer only|Check the result/);
  await checkPanel('/changes last', 'Changes · last');
  await checkPanel('/side new Check the result', 'Temporary answer only');
  const account = await backend();
  const sideUrl = account.url + '/api/threads/' + id + '/side-threads';
  const headers = { Authorization: 'Bearer ' + account.token };
  const [side] = await (await fetch(sideUrl, { headers })).json();
  assert.equal(side.turns.length, 1);
  await checkPanel('/side ' + side.id + ' follow up', 'Hello from the fixture');
  assert.match(userTextOf(model.requests.at(-1)), /Temporary answer only/);
  assert.equal((await fetch(sideUrl + '/' + side.id + '/1', { method: 'DELETE', headers })).status, 409);
  assert.equal((await fetch(sideUrl + '/' + side.id + '/2', { method: 'DELETE', headers })).status, 200);
  assert.doesNotMatch(JSON.stringify(await replay(id)), /Temporary answer only|Check the result/);
  writeFileSync(join(world.project, '.env'), 'PRIVATE_SMOKE_VALUE');
  await checkPanel('/side tools', 'Saved side conversations');
  send('/side tools new Inspect workspace');
  await see('Allow the model to search');
  terminal?.write('Confirm\r');
  await see('Read via side tools');
  assert.doesNotMatch(JSON.stringify(model.requests.at(-1)), /PRIVATE_SMOKE_VALUE/);
  terminal?.write('\x1b');
  await sleep(170);
  const history = async (label: string) => {
    send('/' + label.toLowerCase());
    await see('Confirm ' + label);
    await see('proof.txt');
    output = '';
    terminal?.write('Confirm ' + label + '\r');
  };
  writeFileSync(proof, 'subsequent edit');
  await history('Undo');
  await see('Changed since the turn');
  assert.equal(readFileSync(proof, 'utf8'), 'subsequent edit');
  writeFileSync(proof, 'Made by the service');
  await history('Undo');
  await see('Undo complete');
  await waitFor(() => !existsSync(proof), 'undid file creation');
  assert.equal(readFileSync(join(world.project, 'concurrent.txt'), 'utf8'), 'unrelated');
  assert.equal(readFileSync(unrelated, 'utf8'), 'keep this edit');
  await sleep(420);
  assert.doesNotMatch(JSON.stringify((await replay(id))[2].value.messages), /Finished writing/);
  terminal?.write('\x15');
  await sleep(130);
  await history('Redo');
  await see('Redo complete');
  await sleep(420);
  assert.equal(readFileSync(proof, 'utf8'), 'Made by the service');
  assert.match(JSON.stringify((await replay(id))[2].value.messages), /Finished writing/);
  assert.equal(readFileSync(unrelated, 'utf8'), 'keep this edit');
  for (let i = 0; i < 4; i++) writeFileSync(join(world.project, 'z-' + i + '.txt'), 'target-' + i);
  send('/diff keep.txt');
  await see('OLD · before');
  terminal?.write('m');
  await see('✓ reviewed');
  terminal?.write('c');
  await see('✓ reviewed · c expand');
  terminal?.write('\x1b[27;2;77~'); // Shift+M with xterm modifyOtherKeys
  await see('Δ proof.txt');
  output = '';
  terminal?.write('\x1b');
  await sleep(180);
  send('/diff keep.txt');
  await see('✓ reviewed');
  terminal?.write('u');
  await see('Unified');
  terminal?.write('w');
  await see('· wrap');
  terminal?.write('g');
  await see('· all patches');
  terminal?.write('U');
  await see('Δ proof.txt');
  terminal?.write('?');
  await see('Case-sensitive search');
  send('target-3');
  await see('Δ z-3.txt');
  await see('Match 1/1');
  terminal?.write('c');
  await see('Collapse reviewed');
  terminal?.write('f');
  await see('select file');
  terminal?.write('\x1b');
  await sleep(140);
  terminal?.write('\x1b');
  await sleep(180);
  await checkPanel('/changes', 'Changes · thread');
  await checkPanel('/files proof', 'Files · proof');
  send('/changes proof.txt');
  await see('OLD · before');
  await see('NEW · after');
  terminal?.write('/');
  await see('Search both sides');
  send('Made by');
  await see('Match 1/1');
  terminal?.write('\r');
  await see('Comment · proof.txt · new 1');
  send('Original comment');
  await see('Comment saved');
  const reviewUrl = account.url + '/api/threads/' + id + '/review-comments';
  const other = {
    id: 'second',
    file: 'proof.txt',
    side: 'new',
    line: 1,
    snippet: 'Made by the service',
    text: 'Second client',
  };
  const writeReview = (body: object) =>
    fetch(reviewUrl, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  assert.equal((await writeReview({ comments: [other] })).status, 200);
  for (const extra of [' one', ' two']) {
    terminal?.write('e');
    await see('Edit · proof.txt');
    send(extra);
    await see('Comment saved');
    await see('Second client');
  }
  const both = await (await fetch(reviewUrl, { headers })).json();
  assert.equal(both.length, 2);
  assert.equal(both[0].text, 'Original comment one two');
  terminal?.write('e');
  await see('Edit · proof.txt');
  const concurrent = [{ ...both[0], text: 'Same line changed elsewhere' }];
  assert.equal((await writeReview({ base: both, comments: concurrent })).status, 200);
  send(' stale edit');
  await see('Review changed elsewhere');
  await see('Same line changed elsewhere');
  assert.equal((await writeReview({ base: concurrent, comments: [both[0]] })).status, 200);
  terminal?.write('\x1b');
  await sleep(180);
  await checkPanel('/review', 'Original comment');
  send('/review edit 1 Check wording');
  await see('Updated review comment 1');
  await checkPanel('/review', 'Check wording');
  const current = await (await fetch(reviewUrl, { headers })).json();
  const changed = [{ ...current[0], text: 'Second client edited' }];
  assert.equal((await writeReview({ base: current, comments: changed })).status, 200);
  send('/review send');
  await see('Review changed');
  terminal?.write('\r');
  await see('Attach these');
  terminal?.write('Cancel\r');
  await sleep(180);
  assert.ok(!output.includes('Comments attached'));
  send('/review send');
  await see('Comments attached');
  assert.equal((await writeReview({ base: changed, comments: current })).status, 200);
  await see('1 comment');
  assert.ok(!output.includes('1 comments'));
  send('Consider this feedback');
  await see('Hello from the fixture');
  await see('ready');
  const sentReview = userTextOf(model.requests.at(-1));
  assert.match(sentReview, /proof\.txt:1\n> Made by the service\nSecond client edited/);
  assert.match(sentReview, /Consider this feedback/);
  assert.match(JSON.stringify(await replay(id)), /Second client edited/);
  await checkPanel('/review', 'Check wording');
  assert.equal((await writeReview({ base: current, comments: [] })).status, 200);
  const readme = join(world.project, 'README.md');
  const original = readFileSync(readme, 'utf8');
  writeFileSync(readme, 'replacement line one\nreplacement line two\n');
  send('/changes worktree README.md');
  await see('OLD · before');
  terminal?.write('\x1b[Dv\x1b[B\r');
  await see('old 1–2');
  assert.ok(!output.includes('Saving…'));
  send('Removed range');
  await see('Comment saved');
  await see('old 1–2 · Removed range');
  terminal?.resize(56, 24);
  await see('change side');
  terminal?.write('\x1b');
  await sleep(180);
  terminal?.resize(130, 42);
  await sleep(180);
  const comments = await (await fetch(reviewUrl, { headers })).json();
  assert.equal(comments[0].side, 'old');
  assert.equal(comments[0].snippet, original.split('\n').slice(0, 2).join('\n'));
  assert.equal(comments[0].endLine, 2);
  send('/review remove 1');
  await see('Saved 0 review comments');
  writeFileSync(readme, original);
  send('queue');
  await see('Testing');
  send('/follow another turn');
  await see('1 follow-up');
  await see('Hello from the fixture');
  await waitFor(() => model.requests.some((body: object) => userTextOf(body).includes('another turn')), 'follow-up');
  await see('ready');
  send('slow');
  await see('slowly');
  send('/follow remove this');
  await see('1 follow-up');
  send('/queue remove 1');
  await sleep(220);
  send('/queue');
  await see('Queue empty');
  send('/follow recover this');
  await see('1 follow-up');
  send('/stop');
  await see('ready');
  await see('Queued text restored');
  await see('recover this');
  terminal?.write('\x15');
  await sleep(150);
  assert.equal((await replay(id)).at(-1).result.aborted, true);
  mirrored = '';
  send('slow');
  await see('slowly');
  await quit();
  await waitFor(() => mirrored.includes('slowly working'), 'observer sees run complete after detach');
  start('--resume', id);
  await see('ready');
  assert.ok(terminal);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const picture = join(world.base, 'test image.png');
  const note = join(world.project, 'test note.txt');
  writeFileSync(picture, Buffer.from(png, 'base64'));
  writeFileSync(note, 'check text attachment');
  send(note);
  await see('Attached');
  send('/clear');
  await sleep(120);
  terminal.write('\x1b[200~' + pathToFileURL(picture).href + " '" + note + "'" + '\x1b[201~');
  await see('Attached');
  send('look at this');
  await see('ready');
  assert.match(userTextOf(model.requests.at(-1)), /check text attachment/);
  assert.ok(JSON.stringify(model.requests.at(-1)).includes('data:image/png;base64,' + png));
  send('tall');
  await see('virtual-84');
  await see('ready');
  output = '';
  terminal.write('\x1b[5~');
  await see('virtual-55');
  output = '';
  terminal.write('\x1b[6~');
  await see('virtual-84');
  send('/search virtual-15');
  await see('Find in transcript');
  output = '';
  terminal.write('\r');
  await see('virtual-15');
  observer.kill();
  observer = undefined;
  send('slow');
  await see('slowly');
  const slowRequests = () => model.requests.filter((body) => userTextOf(body) === 'slow').length;
  const beforeRestart = slowRequests();
  output = '';
  await shutdown();
  await see('reconnecting');
  output = '';
  service = serve();
  await see('ready');
  const interrupted = (await replay(id))[2].value.view;
  assert.equal(interrupted.runError?.code, 'aborted');
  await see(interrupted.runError.message);
  send('after restart');
  await see('Recovered session');
  assert.equal(slowRequests(), beforeRestart);
  await see('ready');
  send('/terminal');
  await see('Ctrl+] to detach');
  await sleep(350);
  send('echo console-$((7+13))');
  await see('console-20');
  output = '';
  terminal.write('\x1d');
  await see('ready');
  send('/terminal pane');
  await see('Ctrl+] to detach');
  await sleep(250);
  terminal.write('\x1b[101;1u\x1b[101;1:3ucho split-$((6+8))\x1b[13u');
  await see('split-14');
  output = '';
  terminal.write('\x1b[93;5u');
  await see('ready');
  const beforeSwitch = model.requests.length;
  send('/new');
  await waitFor(() => output.includes('ready') && list().trim().split('\n').length === 2, 'second thread');
  const nextId = list()
    .trim()
    .split('\n')
    .map((s) => s.split(' ')[0])
    .find((s) => s !== id);
  assert.ok(nextId);
  await waitFor(
    () => output.includes(nextId) && output.slice(output.indexOf(nextId)).includes('ready'),
    'new thread ready',
  );
  send('/name SecondThread');
  await see('Renamed');
  const second = list()
    .split('\n')
    .find((row) => row.includes('SecondThread'))
    ?.split(' ')[0];
  assert.ok(second && second !== id);
  send('/tabs close');
  await see('Recovered session');
  await see('ready');
  send('/tabs reopen');
  await see(second);
  await see('ready');
  send('/resume ' + id.slice(0, 8));
  await see('Recovered session');
  await see('ready');
  assert.ok(output.includes(id));
  terminal.write('unsent-draft');
  await see('unsent-draft');
  output = '';
  terminal.write('\x12');
  await see('Resume thread');
  terminal.write('SecondThread\r');
  await waitFor(
    () => output.includes(second) && output.slice(output.indexOf(second)).includes('ready'),
    'switched to second thread',
  );
  assert.ok(output.includes(second));
  send('/resume ' + id);
  await see('Recovered session');
  await see('ready');
  await see('unsent-draft');
  await waitFor(() => output.lastIndexOf('ready') > output.indexOf('unsent-draft'), 'draft restored in ready thread');
  terminal.write('\x15');
  await sleep(150);
  const known = new Set([id, second]);
  let branch = '';
  for (const action of ['/clone', '/fork current']) {
    send(action);
    await waitFor(
      () => output.includes('Recovered session') && list().trim().split('\n').length > known.size,
      action + ' created thread',
    );
    const newIds = list()
      .trim()
      .split('\n')
      .map((row) => row.split(' ')[0])
      .filter((key) => !known.has(key));
    assert.equal(newIds.length, 1);
    branch = newIds[0];
    await see(branch);
    await waitFor(() => output.lastIndexOf('ready') > output.indexOf(branch), action + ' opened thread');
    known.add(branch);
  }
  assert.equal(list().trim().split('\n').length, 4);
  const { url, token } = await backend();
  assert.equal(
    (await fetch(url + '/api/threads/' + branch, { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } }))
      .status,
    204,
  );
  await see('Thread was removed');
  output = '';
  terminal.write('\x12');
  await see('Resume thread');
  terminal.write('SecondThread\r');
  await see(second);
  await see('ready');
  assert.equal(model.requests.length, beforeSwitch);
  // Leaving an active thread detaches its stream. Rejoining must not cancel or resend it.
  send('slow');
  await see('slowly');
  send('/switch ' + id);
  await see('Recovered session');
  await see('ready');
  send('/resume ' + second);
  await see('slowly working');
  await waitFor(() => output.lastIndexOf('ready') > output.indexOf('slowly working'), 'resumed run finished');
  assert.equal(model.requests.length, beforeSwitch + 1);
  send('/edit last');
  await see('Edit the draft and send to branch');
  output = '';
  terminal.write('\x0c');
  await see('Select model');
  terminal.write('\x1b');
  await sleep(180);
  assert.equal(model.requests.length, beforeSwitch + 1);
  output = '';
  terminal.write('\x1b');
  await see('Edit cancelled');
  send('/regenerate last');
  await see('Run this turn again');
  output = '';
  terminal.write('\x1b[B\r');
  await waitFor(() => model.requests.length === beforeSwitch + 2, 'regenerated prompt');
  assert.equal(userTextOf(model.requests.at(-1)), 'slow');
  await see('slowly working');
  await waitFor(() => output.lastIndexOf('ready') > output.indexOf('slowly working'), 'regenerated turn finished');
  const tree = await fetch(url + '/api/threads/' + second + '/tree', {
    headers: { Authorization: 'Bearer ' + token },
  });
  const turns = (await tree.json()).rows.filter((row: { kind: string }) => row.kind === 'turn');
  assert.equal(turns.length, 2);
  assert.notEqual(turns[0].id, turns[1].id);
  assert.equal(turns[0].parentId, turns[1].parentId, 'regenerating creates a sibling turn');
  send('/literal /quit');
  await see('Hello from the fixture');
  await see('ready');
  send('/edit last');
  await see('/literal /quit');
  terminal.write('\x1b');
  await see('Edit cancelled');
  await quit();

  writeFileSync(join(world.data, 'console-keys.json'), '{bad');
  start('--tui-mode', 'regular', '--resume', id);
  await see('ready');
  await see('Recovered session');
  await checkPanel('/debug', 'regular');
  await quit();

  // Exercise the real host RPC and console against a simulated signed-in desktop.
  // Its workbench is the fixture backend. Desktop tests separately check the HTTP relay.
  const discovery = JSON.parse(readFileSync(join(world.data, 'service.json'), 'utf8'));
  const desktop = createConnection(discovery.socket);
  const host = crypto.randomUUID();
  const destination = crypto.randomUUID();
  let copied = false;
  let connected = false;
  createInterface({ input: desktop }).on('line', (line) => {
    const frame = JSON.parse(line);
    if (frame.t !== 'call') return;
    if (frame.method === 'console.transfer') {
      const preview = {
        source: {
          repository: 'a'.repeat(64),
          commit: 'b'.repeat(40),
          checkpoint: 'c'.repeat(64),
          title: 'Title',
          summary: 'Summary',
          messages: 2,
          shortened: 1,
          omitted: 0,
        },
        checkout: { key: 'd'.repeat(64), project: 'example' },
      };
      const address = { source: host, thread: id, destination };
      copied = 'checkout' in frame.params;
      assert.deepEqual(
        frame.params,
        copied ? { ...address, checkpoint: preview.source.checkpoint, checkout: preview.checkout.key } : address,
      );
      desktop.write(
        JSON.stringify({ t: 'result', id: frame.id, result: copied ? { thread: second, title: 'Copied' } : preview }) +
          '\n',
      );
      return;
    }
    if (frame.method === 'console.connect') {
      assert.deepEqual(frame.params, { host });
      connected = true;
    } else if (frame.method === 'console.projects' || frame.method === 'console.create') {
      const creating = frame.method === 'console.create';
      assert.deepEqual(frame.params, creating ? { host, project: 'studio', title: 'New thread' } : { host });
      desktop.write(JSON.stringify({ t: 'result', id: frame.id, result: creating ? second : ['studio'] }) + '\n');
      return;
    } else assert.equal(frame.method, 'console.directory');
    const result =
      frame.method === 'console.connect'
        ? { url, token, port: Number(new URL(url).port) }
        : [
            { host, name: 'Fixture', connected: true, threads: [{ id }] },
            { host: destination, name: 'Receiver', connected: true, threads: [] },
          ];
    desktop.write(JSON.stringify({ t: 'result', id: frame.id, result }) + '\n');
  });
  desktop.write(
    JSON.stringify({ t: 'hello', token: discovery.token }) +
      '\n' +
      JSON.stringify({ t: 'call', id: 1, method: 'attach' }) +
      '\n',
  );
  start('--machine', 'cloud:Fixture', '--resume', id);
  await see('Fixture');
  await see('Recovered session');
  await see('ready');
  assert.ok(connected);
  send('/transfer Receiver');
  await see('Copy 2 messages');
  assert.equal(copied, false);
  terminal.write('Confirm\r');
  await see('Copied to Receiver');
  assert.equal(copied, true);
  send('!echo forbidden');
  await see('Unavailable through the Cloud workbench');
  send('aside from this');
  await see('Hello from the fixture');
  await see('ready');
  assert.equal(userTextOf(model.requests.at(-1)), 'aside from this');
  send('cloud prompt');
  await see('Hello from the fixture');
  await see('ready');
  assert.equal(userTextOf(model.requests.at(-1)), 'cloud prompt');
  send('/new');
  await see('New Cloud thread · select project');
  terminal.write('\r');
  await see('Create a thread in studio?');
  terminal.write('Create\r');
  await see(second);
  await see('ready');
  desktop.destroy();
  output = '';
  await shutdown();
  await see('reconnecting');
  const end = new Promise<{ exitCode: number }>((resolve) => terminal?.onExit(resolve));
  terminal.write('\x03');
  assert.equal((await Promise.race([end, sleep(4000, { exitCode: -1 }, { ref: false })])).exitCode, 0);
  terminal = undefined;
  console.log('Console smoke passed');
} finally {
  observer?.kill();
  terminal?.kill();
  await shutdown();
  await model.stop();
  world.dispose();
}
