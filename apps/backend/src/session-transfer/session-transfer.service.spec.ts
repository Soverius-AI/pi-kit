import { ConflictException, NotFoundException } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PiSessionEntry } from '@pi-kit/pi-adapter';
import type { RemoteTransferImport } from '@pi-kit/remote-protocol';
import type { MetaRepository } from '../db/meta.repository';
import type { RedactionService } from '../db/redaction.service';
import type { ThreadRow, ThreadsRepository } from '../db/threads.repository';
import type { PiSessionService } from '../pi/pi-session.service';
import { readSession, readTransferOrigin } from '../pi/session-files';
import type { TrustService } from '../pi/trust.service';
import type { ThreadStatusService } from '../threads/thread-status.service';
import type { ThreadsService } from '../threads/threads.service';
import { SessionTransferService } from './session-transfer.service';
import { TransferCheckout } from './transfer-checkout';

vi.mock('../pi/load-pi', () => ({
  loadPi: () => import('@earendil-works/pi-coding-agent'),
  loadPiMcp: () => import('@earendil-works/pi-mcp'),
}));

class Computer {
  static readonly thread = 'thread-1';
  static readonly origin = 'https://example.invalid/team/mono.git';

  readonly base = realpathSync(mkdtempSync(join(tmpdir(), 'pikit-transfer-')));
  readonly rows = new Map<string, ThreadRow>();
  readonly workspaces: { cwd: string; name: string | null; hidden: boolean }[] = [];
  readonly adopted: string[] = [];
  entries: PiSessionEntry[] = [];
  activity: 'idle' | 'running' | 'waiting' = 'idle';
  busy = false;
  dialogs: unknown[] = [];
  trusted = true;
  readonly service = new SessionTransferService(
    { get: async (id: string) => this.rows.get(id) } as unknown as ThreadsRepository,
    {
      adopt: async (session: { id: string; path: string; cwd: string }) => {
        this.adopted.push(session.id);
        this.rows.set(session.id, { id: session.id, cwd: session.cwd, sessionPath: session.path } as ThreadRow);
      },
    } as unknown as ThreadsService,
    {
      pendingDialogs: () => this.dialogs,
      isBusy: () => this.busy,
      treeSource: async () => ({ entries: this.entries, leafId: this.entries.at(-1)?.id ?? null }),
    } as unknown as PiSessionService,
    {
      stateOf: async () => ({ activity: this.activity, summary: 'Token sk-ant-api03-' + 'a'.repeat(40) + ' rotated.' }),
    } as unknown as ThreadStatusService,
    { listWorkspaces: async () => this.workspaces } as unknown as MetaRepository,
    { extraPatterns: () => [] } as unknown as RedactionService,
    { state: async () => ({ status: this.trusted ? 'trusted' : 'untrusted' }) } as unknown as TrustService,
  );

  static git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  }

  static entry(id: string, parentId: string | null, role: string, content: unknown): PiSessionEntry {
    return {
      id,
      parentId,
      type: 'message',
      timestamp: '2026-12-08T10:00:00.000Z',
      message: { role, content, timestamp: 1_800_000_000_000 },
    } as unknown as PiSessionEntry;
  }

  checkout(name: string, origin = Computer.origin): string {
    const cwd = join(this.base, name);
    mkdirSync(cwd);
    Computer.git(cwd, 'init', '--quiet');
    writeFileSync(join(cwd, 'README.md'), 'mono');
    Computer.git(cwd, 'add', '-A');
    Computer.git(
      cwd,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'Fixture',
      '--date=2026-12-08T10:00:00Z',
    );
    Computer.git(cwd, 'config', 'remote.origin.url', origin);
    return cwd;
  }

  clone(source: string, name: string, origin = Computer.origin): string {
    Computer.git(this.base, 'clone', '--quiet', source, name);
    const cwd = join(this.base, name);
    Computer.git(cwd, 'config', 'remote.origin.url', origin);
    return cwd;
  }

  session(cwd: string): void {
    this.rows.set(Computer.thread, {
      id: Computer.thread,
      cwd,
      sessionPath: join(this.base, 'source.jsonl'),
      leafId: null,
      title: 'Fix the build',
      lastLine: null,
      worktreePath: null,
    } as unknown as ThreadRow);
    this.entries = [
      Computer.entry('e1', null, 'user', 'Why does the build fail?'),
      Computer.entry('e2', 'e1', 'assistant', [
        { type: 'thinking', thinking: 'private' },
        { type: 'text', text: 'The lockfile is stale.' },
      ]),
      Computer.entry('e3', 'e2', 'toolResult', 'ignored'),
      Computer.entry('e4', 'e3', 'user', 'x'.repeat(7000)),
    ];
  }

  project(cwd: string, name: string | null = null, hidden = false): void {
    this.workspaces.push({ cwd, name, hidden });
  }

  inspect() {
    return this.service.execute({ type: 'transferInspect', threadId: Computer.thread });
  }

  async import(checkout: string, extra: Partial<RemoteTransferImport> = {}) {
    const input = await this.importInput(checkout, extra);
    return { input, result: await this.service.execute({ type: 'transferImport', input }) };
  }

  async importInput(checkout: string, extra: Partial<RemoteTransferImport> = {}): Promise<RemoteTransferImport> {
    const git = await TransferCheckout.identify(checkout);
    if (!git) throw new Error('The fixture checkout has no identity.');
    return {
      id: randomUUID(),
      checkout: TransferCheckout.digest(checkout),
      sourceHost: '5987f389-cc70-4bbd-95b3-d7a7798fb180',
      sourceThread: 'source-thread',
      history: {
        source: {
          ...git,
          checkpoint: 'c'.repeat(64),
          title: 'Fix the build',
          summary: 'The lockfile was stale.',
          messages: 2,
          omitted: 0,
          shortened: 0,
        },
        messages: [
          { role: 'user', text: 'Why does the build fail?', timestamp: 1_800_000_000_000 },
          { role: 'assistant', text: 'The lockfile is stale.', timestamp: 1_800_000_001_000 },
        ],
      },
      ...extra,
    };
  }
}

describe('SessionTransferService', () => {
  let computer: Computer;

  beforeEach(() => {
    computer = new Computer();
    const agent = join(computer.base, 'agent');
    mkdirSync(agent);
    vi.stubEnv('PI_CODING_AGENT_DIR', agent);
    vi.stubEnv('PI_OFFLINE', '1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(computer.base, { recursive: true, force: true });
  });

  it('describes the text conversation of an idle session at a clean checkout, shortened and with secrets masked', async () => {
    const cwd = computer.checkout('source');
    computer.session(cwd);
    const inspected = await computer.inspect();
    expect(inspected).toEqual({
      status: 'transferSource',
      source: {
        ...(await TransferCheckout.identify(cwd)),
        checkpoint: expect.stringMatching(/^[a-f0-9]{64}$/),
        title: 'Fix the build',
        summary: expect.not.stringContaining('sk-ant-api03-'),
        messages: 3,
        omitted: 0,
        shortened: 1,
      },
    });
    if (inspected.status !== 'transferSource') throw new Error('Expected a source.');
    const read = await computer.service.execute({
      type: 'transferRead',
      threadId: Computer.thread,
      checkpoint: inspected.source.checkpoint,
    });
    if (read.status !== 'transferHistory') throw new Error('Expected a history.');
    expect(read.history.messages.map(({ role, text }) => [role, text.length])).toEqual([
      ['user', 24],
      ['assistant', 22],
      ['user', SessionTransferService.messageLength],
    ]);
    await expect(
      computer.service.execute({ type: 'transferRead', threadId: Computer.thread, checkpoint: 'd'.repeat(64) }),
    ).rejects.toThrow('The source session changed. Check the transfer again.');
  });

  it('refuses a source that does not exist, runs, waits for an answer or has no text', async () => {
    await expect(computer.inspect()).rejects.toBeInstanceOf(NotFoundException);
    computer.session(computer.checkout('source'));
    computer.activity = 'running';
    await expect(computer.inspect()).rejects.toThrow('Wait for the source run to finish');
    computer.activity = 'waiting';
    await expect(computer.inspect()).rejects.toThrow('Resolve pending approvals');
    computer.activity = 'idle';
    computer.dialogs = [{}];
    await expect(computer.inspect()).rejects.toThrow('Resolve pending approvals');
    computer.dialogs = [];
    computer.entries = [Computer.entry('e1', null, 'toolResult', 'only a tool')];
    await expect(computer.inspect()).rejects.toThrow('The source has no text conversation to copy.');
  });

  it('refuses a source without a network origin, with uncommitted changes, or whose changes Git does not report in time', async () => {
    const cwd = computer.checkout('source');
    computer.session(cwd);
    writeFileSync(join(cwd, 'draft.txt'), 'uncommitted');
    await expect(computer.inspect()).rejects.toThrow('The source has uncommitted changes.');
    rmSync(join(cwd, 'draft.txt'));
    vi.spyOn(TransferCheckout, 'changes').mockResolvedValueOnce(undefined);
    await expect(computer.inspect()).rejects.toThrow(SessionTransferService.SOURCE_CHANGES_UNKNOWN);
    Computer.git(cwd, 'config', '--unset', 'remote.origin.url');
    await expect(computer.inspect()).rejects.toThrow('The source needs a Git checkout with a network origin');
  });

  it('finds the destination by origin and commit and asks Git for the changes of that project only', async () => {
    const source = computer.checkout('source');
    const match = computer.clone(source, 'match', 'git@example.invalid:team/mono.git');
    computer.project(computer.clone(source, 'elsewhere', 'https://example.invalid/team/other.git'));
    computer.project(match, 'Mono');
    computer.project(computer.base);
    computer.project(computer.clone(source, 'hidden'), null, true);
    const changes = vi.spyOn(TransferCheckout, 'changes');
    const expected = await TransferCheckout.identify(source);
    if (!expected) throw new Error('The fixture checkout has no identity.');
    await expect(computer.service.execute({ type: 'transferCheckout', repository: expected })).resolves.toEqual({
      status: 'transferCheckout',
      checkout: { key: TransferCheckout.digest(match), project: 'Mono' },
    });
    expect(changes.mock.calls).toEqual([[match]]);
  });

  it('names what keeps a destination from taking the session', async () => {
    const source = computer.checkout('source');
    const expected = await TransferCheckout.identify(source);
    if (!expected) throw new Error('The fixture checkout has no identity.');
    const find = () => computer.service.execute({ type: 'transferCheckout', repository: expected });
    await expect(find()).rejects.toThrow('The destination needs an open project at the same repository and commit.');
    const match = computer.clone(source, 'match');
    computer.project(match);
    vi.spyOn(TransferCheckout, 'changes').mockResolvedValueOnce(undefined);
    await expect(find()).rejects.toThrow(SessionTransferService.DESTINATION_CHANGES_UNKNOWN);
    writeFileSync(join(match, 'draft.txt'), 'uncommitted');
    await expect(find()).rejects.toThrow('The destination has uncommitted changes.');
    rmSync(join(match, 'draft.txt'));
    computer.trusted = false;
    await expect(find()).rejects.toThrow('Review the destination project trust');
    computer.trusted = true;
    computer.project(computer.clone(source, 'twin'));
    await expect(find()).rejects.toThrow('The destination has several matching projects.');
  });

  it('imports the history once as a thread that names its origin, and answers a repeated import with the same receipt', async () => {
    const destination = computer.clone(computer.checkout('source'), 'destination');
    computer.project(destination);
    const { input, result } = await computer.import(destination);
    expect(result).toEqual({ status: 'transferComplete', receipt: { thread: input.id, title: 'Fix the build' } });
    expect(computer.adopted).toEqual([input.id]);
    const path = computer.rows.get(input.id)?.sessionPath ?? '';
    expect(await readTransferOrigin(path)).toEqual({ host: input.sourceHost, thread: 'source-thread' });
    const saved = await readSession(path);
    expect(saved).toMatchObject({ id: input.id, cwd: destination });
    expect(JSON.stringify(saved.entries)).toContain('Handoff from another pi-kit remote at commit');

    await expect(computer.service.execute({ type: 'transferImport', input })).resolves.toEqual(result);
    await expect(
      computer.service.execute({ type: 'transferImport', input: { ...input, sourceThread: 'another-thread' } }),
    ).rejects.toThrow('The transfer ID belongs to another copy.');
  });

  it('refuses two different imports under one transfer id while the first is still running', async () => {
    const destination = computer.clone(computer.checkout('source'), 'destination');
    computer.project(destination);
    const input = await computer.importInput(destination);
    const first = computer.service.execute({ type: 'transferImport', input });
    await expect(
      computer.service.execute({ type: 'transferImport', input: { ...input, sourceThread: 'another-thread' } }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(first).resolves.toMatchObject({ status: 'transferComplete' });
  });
});
