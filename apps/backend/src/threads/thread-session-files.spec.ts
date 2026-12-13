import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Message } from '@ag-ui/core';
import { ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../db/database.service';
import type { MetaRepository } from '../db/meta.repository';
import type { ThreadRow, ThreadsRepository } from '../db/threads.repository';
import { ThreadsService } from './threads.service';
import { ThreadProtectionTesting } from '../pi/thread-protection.testing';
import * as files from '../pi/session-files';
import { SessionIndex } from '../pi/session-index';
import { setupThreadStore } from './threads.testing';

vi.mock('../pi/load-pi', () => ({ loadPi: async () => await import('@earendil-works/pi-coding-agent') }));

let base: string;
let project: string;
let db: DatabaseService;
let rows: ThreadsRepository;
let meta: MetaRepository;

describe('threads over real session files', () => {
  let index: SessionIndex;
  let disk: ThreadsService;
  const sessions = () => join(base, 'pi');
  const folder = () => join(base, 'pi', 'project');
  const card = (id: string, output: string): Message[] => [
    {
      id: `${id}-call`,
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: `${id}-tc`, type: 'function', function: { name: 'bash', arguments: '{"command":"npm test"}' } },
      ],
    },
    { id: `${id}-result`, role: 'tool', toolCallId: `${id}-tc`, content: output },
  ];

  beforeEach(async () => {
    ({ base, project, db, rows, meta } = await setupThreadStore());
    index = new SessionIndex(sessions);
    disk = new ThreadsService(
      rows,
      { lastRun: () => undefined } as never,
      meta,
      {
        dispose: vi.fn(),
        scanSessions: async () => await index.scan(),
        has: () => false,
        treeSource: async (_id: string, path: string) => await files.readSession(path),
        modelWindow: async () => undefined,
        // pi's `forkFrom` through `files.forkSession`, but into the test's folder rather than the user's agent folder.
        forkSession: async (path: string, cwd: string, options?: files.CopyOptions) =>
          await files.forkSession(path, cwd, { ...options, sessionDir: join(base, 'pi', 'forks') }),
        cloneSession: files.cloneSession,
      } as never,
      {
        stateOf: () => ({ activity: 'idle', lastRun: null }),
        listChanged: vi.fn(),
        touchAll: vi.fn(),
        gone: vi.fn(),
      } as never,
      { describe: () => undefined, sweep: async () => undefined } as never,
      { headOf: async () => null, estimateBases: async () => undefined } as never,
      { defaultCwd: project } as never,
      ThreadProtectionTesting.bypass(),
    );
    vi.spyOn(disk as unknown as { detail(row: ThreadRow): Promise<unknown> }, 'detail').mockImplementation(
      async (row) => row,
    );
  });

  describe('reconcile', () => {
    /** An app thread with a pi file of two messages and a display row, as a reconcile pass leaves it. */
    const appThread = async () => {
      const made = await files.importHistory(
        project,
        'Kept',
        [
          { role: 'user', text: 'Run the tests', timestamp: 1 },
          { role: 'assistant', text: 'All tests pass.', timestamp: 2 },
        ],
        {},
        folder(),
      );
      await rows.insertDraft({ id: made.id, sessionPath: made.path, cwd: project, baseCommit: null });
      await rows.addEngineDisplay(made.id, new Map([['entry', card('a', 'ok')]]));
      await disk.reconcile();
      expect(await rows.get(made.id)).toMatchObject({ origin: 'app', messageCount: 2 });
      return made;
    };
    const intact = async (id: string) => {
      expect(await rows.get(id)).toMatchObject({ origin: 'app', messageCount: 2 });
      expect((await rows.engineDisplay(id)).size).toBe(1);
    };

    it('keeps a thread and its rows while the sessions volume is missing, also after a restart, and removes them once a readable folder lacks the file', async () => {
      const made = await appThread();
      renameSync(sessions(), join(base, 'unmounted'));
      await disk.reconcile();
      await intact(made.id);
      // A restart: a fresh index knows nothing, and the folder still cannot be listed.
      index = new SessionIndex(sessions);
      await disk.reconcile();
      await intact(made.id);

      renameSync(join(base, 'unmounted'), sessions());
      await disk.reconcile();
      await intact(made.id);

      rmSync(made.path);
      await disk.reconcile();
      expect(await rows.get(made.id)).toBeUndefined();
      expect((await rows.engineDisplay(made.id)).size).toBe(0);
    });

    it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
      'keeps a thread whose session folder loses access (EACCES), and does not reindex it as a CLI session when access returns',
      async () => {
        const made = await appThread();
        try {
          chmodSync(dirname(made.path), 0o000);
          await disk.reconcile();
          await intact(made.id);
          index = new SessionIndex(sessions);
          await disk.reconcile();
          await intact(made.id);
        } finally {
          chmodSync(dirname(made.path), 0o755);
        }
        await disk.reconcile();
        await intact(made.id);
      },
    );
  });

  describe('fork and clone of a thread with imported tool cards', () => {
    /** A pi file an engine switch wrote (the import marker, then text only), with a second branch from the question. */
    const engineSession = async () => {
      const pi = await import('@earendil-works/pi-coding-agent');
      const manager = pi.SessionManager.create(project, folder());
      manager.appendCustomEntry('pi-kit.engine-import', { threadId: manager.getSessionId(), revision: 0 });
      const question = manager.appendMessage(
        files.importedMessage({ role: 'user', text: 'Run the tests', timestamp: 1 }),
      );
      const answer = manager.appendMessage(
        files.importedMessage({ role: 'assistant', text: 'All tests pass.', timestamp: 2 }),
      );
      manager.branch(question);
      const other = manager.appendMessage(
        files.importedMessage({ role: 'assistant', text: 'Trying another way.', timestamp: 3 }),
      );
      const source = { id: manager.getSessionId(), path: manager.getSessionFile() as string, answer, other };
      await rows.insertDraft({ id: source.id, sessionPath: source.path, cwd: project, baseCommit: null });
      await rows.addEngineDisplay(
        source.id,
        new Map([
          [answer, card('a', 'TOOL-OUTPUT-ANSWER')],
          [other, card('o', 'TOOL-OUTPUT-OTHER')],
        ]),
      );
      return source;
    };
    /** What the model reads of a copy: pi's file, which must hold neither a tool result nor its output. */
    const modelSees = async (path: string) => {
      const text = readFileSync(path, 'utf8');
      expect(text).not.toContain('TOOL-OUTPUT');
      const session = await files.readSession(path);
      const roles = session.entries.map((e) => (e['message'] as { role?: string } | undefined)?.role);
      expect(roles).toContain('assistant');
      expect(roles).not.toContain('toolResult');
    };

    it('a fork takes the cards of every entry it copied, and keeps them when the source is deleted', async () => {
      const source = await engineSession();
      const fork = (await disk.fork(source.id)) as unknown as ThreadRow;
      expect(fork.id).not.toBe(source.id);
      const copied = await rows.engineDisplay(fork.id);
      expect([...copied.keys()].sort()).toEqual([source.answer, source.other].sort());
      expect(copied.get(source.answer)).toEqual(card('a', 'TOOL-OUTPUT-ANSWER'));
      await modelSees(fork.sessionPath as string);

      await rows.delete(source.id);
      rmSync(source.path);
      await disk.reconcile();
      expect(await rows.get(fork.id)).toBeDefined();
      expect([...(await rows.engineDisplay(fork.id)).keys()].sort()).toEqual([source.answer, source.other].sort());
    });

    it('a clone of one branch takes only that branch’s cards', async () => {
      const source = await engineSession();
      const clone = (await disk.fork(source.id, { entryId: source.answer })) as unknown as ThreadRow;
      const copied = await rows.engineDisplay(clone.id);
      expect([...copied.keys()]).toEqual([source.answer]);
      expect(copied.get(source.answer)).toEqual(card('a', 'TOOL-OUTPUT-ANSWER'));
      await modelSees(clone.sessionPath as string);
      // Staged beside the source and published there, with the source as its parent.
      expect(dirname(clone.sessionPath as string)).toBe(folder());
      expect(await files.readSession(clone.sessionPath as string)).toMatchObject({
        id: clone.id,
        parentSessionPath: source.path,
      });
      expect(readdirSync(join(folder(), files.STAGING_DIR))).toEqual([]);
      // The source keeps its own rows.
      expect((await rows.engineDisplay(source.id)).size).toBe(2);
    });

    describe('a copy before it is published', () => {
      type Copy = { id: string; path: string; cwd: string; staged: string };
      let pi: {
        forkSession(path: string, cwd: string, options?: files.CopyOptions): Promise<Copy>;
        trashSession(path: string): string;
      };
      const forks = () => join(base, 'pi', 'forks');
      const posix = process.platform !== 'win32' && process.getuid?.() !== 0;
      beforeEach(() => {
        pi = (disk as unknown as { sessions: typeof pi }).sessions;
        // The real one moves files to the user's Trash.
        pi.trashSession = vi.fn((path: string) => {
          rmSync(path, { force: true });
          return 'unlink';
        });
      });
      /** Runs `during` once, after pi has written the staged copy and before the app adopts it. */
      const whileCopying = (during: (copy: Copy) => Promise<void>) => {
        const fork = pi.forkSession.bind(pi);
        pi.forkSession = async (path, cwd, options) => {
          pi.forkSession = fork;
          const copy = await fork(path, cwd, options);
          await during(copy);
          return copy;
        };
      };
      const cards = async (id: string) => [...(await rows.engineDisplay(id)).keys()].sort();
      const failCards = () =>
        db.db.exec(
          "CREATE TEMP TRIGGER fail_copy BEFORE INSERT ON thread_engine_display BEGIN SELECT RAISE(ABORT, 'Simulated SQLite IO error'); END;",
        );

      it('stages the copy where no scan lists it, then publishes it where pi would have written it, with its cards', async () => {
        const source = await engineSession();
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          expect(dirname(made.staged)).toBe(join(forks(), files.STAGING_DIR));
          expect(existsSync(made.path)).toBe(false);
          await disk.reconcile();
          expect(await rows.get(made.id)).toBeUndefined();
        });
        const fork = (await disk.fork(source.id)) as unknown as ThreadRow;
        expect(fork).toMatchObject({ id: copy.id, sessionPath: copy.path });
        expect(dirname(copy.path)).toBe(forks());
        expect(existsSync(copy.staged)).toBe(false);
        expect(await files.readSession(copy.path)).toMatchObject({
          id: copy.id,
          cwd: project,
          parentSessionPath: source.path,
        });
        expect(await rows.get(fork.id)).toMatchObject({
          origin: 'app',
          parentSessionPath: source.path,
          messageCount: 3,
        });
        expect(await cards(fork.id)).toEqual([source.answer, source.other].sort());
        expect(await rows.pendingCopies()).toEqual([]);
        expect(await rows.all()).toHaveLength(2);
      });

      it('fails visibly when the cards cannot be written, leaving neither a file nor a row, and a retry copies them', async () => {
        const source = await engineSession();
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          await disk.reconcile();
        });
        await failCards();
        try {
          await expect(disk.fork(source.id)).rejects.toThrow('Simulated SQLite IO error');
        } finally {
          await db.db.exec('DROP TRIGGER fail_copy');
        }
        expect(existsSync(copy.path)).toBe(false);
        expect(existsSync(copy.staged)).toBe(false);
        await disk.reconcile();
        expect(await rows.get(copy.id)).toBeUndefined();
        expect(await rows.pendingCopies()).toEqual([]);
        expect(await cards(source.id)).toEqual([source.answer, source.other].sort());

        const retry = (await disk.fork(source.id)) as unknown as ThreadRow;
        expect(await rows.get(retry.id)).toMatchObject({ origin: 'app' });
        expect(await cards(retry.id)).toEqual([source.answer, source.other].sort());
      });

      it.runIf(posix)('lists no session when the staged file of a failed copy cannot be removed either', async () => {
        const source = await engineSession();
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          chmodSync(dirname(made.staged), 0o555);
        });
        await failCards();
        try {
          await expect(disk.fork(source.id)).rejects.toThrow('Simulated SQLite IO error');
        } finally {
          await db.db.exec('DROP TRIGGER fail_copy');
          chmodSync(dirname(copy.staged), 0o755);
        }
        // It stays in the staging folder, which no scan lists.
        expect(existsSync(copy.staged)).toBe(true);
        expect(existsSync(copy.path)).toBe(false);
        expect(await rows.pendingCopies()).toEqual([{ id: copy.id, staged: copy.staged, path: null }]);
        await disk.reconcile();
        expect(existsSync(copy.staged)).toBe(false);
        expect(existsSync(copy.path)).toBe(false);
        expect(await rows.get(copy.id)).toBeUndefined();
        expect(await rows.pendingCopies()).toEqual([]);
      });

      it('refuses to delete the source while it is copied, so the copy keeps its cards', async () => {
        const source = await engineSession();
        let refused: unknown;
        whileCopying(async () => {
          refused = await disk.remove(source.id).catch((error: unknown) => error);
        });
        const fork = (await disk.fork(source.id)) as unknown as ThreadRow;
        expect(refused).toBeInstanceOf(ConflictException);
        expect(await cards(fork.id)).toEqual([source.answer, source.other].sort());

        await disk.remove(source.id);
        expect(await rows.get(source.id)).toBeUndefined();
        expect(await cards(fork.id)).toEqual([source.answer, source.other].sort());
      });

      it('never replaces or removes a file already where the copy would be published', async () => {
        const source = await engineSession();
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          writeFileSync(made.path, 'not ours\n');
        });
        await expect(disk.fork(source.id)).rejects.toThrow('Another session file is already at');
        expect(readFileSync(copy.path, 'utf8')).toBe('not ours\n');
        expect(existsSync(copy.staged)).toBe(false);
        expect(await rows.get(copy.id)).toBeUndefined();
        expect(await rows.pendingCopies()).toEqual([]);
        expect(await cards(source.id)).toEqual([source.answer, source.other].sort());
      });

      it.runIf(posix)(
        'keeps a claimed copy journaled when its publication and the undo fail, and a retry publishes it',
        async () => {
          const source = await engineSession();
          let copy!: Copy;
          whileCopying(async (made) => {
            copy = made;
            chmodSync(forks(), 0o555);
          });
          await db.db.exec(
            "CREATE TEMP TRIGGER keep_copy BEFORE DELETE ON threads BEGIN SELECT RAISE(ABORT, 'Simulated SQLite IO error'); END;",
          );
          try {
            await expect(disk.fork(source.id)).rejects.toBeInstanceOf(ConflictException);
          } finally {
            chmodSync(forks(), 0o755);
            await db.db.exec('DROP TRIGGER keep_copy');
          }
          expect(existsSync(copy.path)).toBe(false);
          expect(await rows.get(copy.id)).toMatchObject({ origin: 'app' });
          expect(await rows.pendingCopies()).toMatchObject([
            { id: copy.id, staged: copy.staged, path: copy.path, proof: { id: copy.id } },
          ]);

          expect(await disk.retryCopies()).toEqual(new Set());
          expect(await rows.pendingCopies()).toEqual([]);
          expect(existsSync(copy.staged)).toBe(false);
          expect(await files.readSession(copy.path)).toMatchObject({ id: copy.id, parentSessionPath: source.path });
          await disk.reconcile();
          expect(await rows.get(copy.id)).toMatchObject({ origin: 'app', messageCount: 3 });
          expect(await cards(copy.id)).toEqual([source.answer, source.other].sort());
        },
      );

      it('leaves a thread under the copy’s ID as it was, also one being deleted', async () => {
        const source = await engineSession();
        const other = join(base, 'other.jsonl');
        writeFileSync(other, '{}\n');
        let copy!: Copy;
        whileCopying(async (made) => {
          copy = made;
          await rows.insertDraft({ id: made.id, sessionPath: other, cwd: project, baseCommit: null });
          await rows.addEngineDisplay(made.id, new Map([['kept', card('k', 'KEPT')]]));
        });
        await expect(disk.fork(source.id)).rejects.toBeInstanceOf(ConflictException);
        expect(await rows.get(copy.id)).toMatchObject({ origin: 'app', sessionPath: other });
        expect(await cards(copy.id)).toEqual(['kept']);
        expect(existsSync(other)).toBe(true);
        expect(existsSync(copy.path)).toBe(false);
        expect(existsSync(copy.staged)).toBe(false);

        whileCopying(async (made) => {
          copy = made;
          await rows.insertDraft({ id: made.id, sessionPath: made.path, cwd: project, baseCommit: null });
          expect(await rows.beginDeletion((await rows.get(made.id)) as ThreadRow, 'delete')).toBe(true);
        });
        await expect(disk.fork(source.id)).rejects.toBeInstanceOf(ConflictException);
        expect(await rows.get(copy.id)).toMatchObject({ deleting: 'delete' });
        expect((await rows.engineDisplay(copy.id)).size).toBe(0);
        expect(existsSync(copy.path)).toBe(false);
        expect(await rows.pendingCopies()).toEqual([]);
      });
    });
  });
});
