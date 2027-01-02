import { createHash } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { buildSessionTree, type ContextWindowLookup, userMessageText } from '@pi-kit/pi-adapter';
import type {
  EntryText,
  NavigateResult,
  SessionTree,
  SideQuestion,
  SideThread,
  TurnHistory,
  TurnHistoryRequest,
} from '@pi-kit/protocol';
import { EngineRegistry } from '../agui/engines/engine-registry';
import { expandFileRefs } from '../agui/file-refs';
import { DatabaseService } from '../db/database.service';
import { PiSessionService } from '../pi/pi-session.service';
import { RunPolicyScope } from '../pi/run-policy';
import { FilesService, previewPath } from '../session/files.service';
import { RunSnapshotsService } from '../snapshots/run-snapshots.service';
import { withTurnTimes } from '../threads/branched-history';
import { checkRevision, nativeRevision } from '../threads/saved-history';
import { ThreadsService } from '../threads/threads.service';
import { portableText } from '../threads/transcript';
import { buildHistoryOutline } from './history-outline';

/**
 * The session graph: reads the thread's tree and moves along it. The transcript
 * follows a leaf change through `PiSessionService.onTreeChanged`, which `PiAgentRunner` turns into a snapshot in
 * the replay log; nothing here talks to AG-UI.
 */
@Injectable()
export class TreeService {
  constructor(
    private readonly database: DatabaseService,
    private readonly snapshots: RunSnapshotsService,
    private readonly threads: ThreadsService,
    private readonly sessions: PiSessionService,
    private readonly files: FilesService,
    private readonly engines: EngineRegistry,
  ) {}

  private readonly redo = new Map<string, { user: string; leaf: string; parent: string | null; pair: string }[]>();

  async sides(id: string, remove?: string, revision?: number): Promise<SideThread[]> {
    await this.threads.cwdOf(id);
    const db = this.database.db;
    if (remove) {
      const result = await db
        .prepare('DELETE FROM side_threads WHERE thread_id=? AND id=? AND json_array_length(turns)=?')
        .run(id, remove, revision);
      if (!result.changes) throw new ConflictException('Side thread changed. Reopen it.');
    }
    const rows = (await db
      .prepare('SELECT id,turns FROM side_threads WHERE thread_id=? ORDER BY updated DESC')
      .all(id)) as { id: string; turns: string }[];
    return rows.map((row) => ({ id: row.id, turns: JSON.parse(row.turns) }));
  }

  async side(id: string, { question, conversation, revision, fileRefs, tools }: SideQuestion) {
    await this.threads.openSession(id);
    try {
      const read = async () => {
        const list = await this.sides(id);
        const item = list.find((s) => s.id === conversation);
        if ((item?.turns.length ?? 0) !== revision) throw new Error('Side thread changed. Reopen it.');
        if (!item && list.length >= 12) throw new Error('Delete a saved side thread first.');
        if (item && item.turns.length >= 32) throw new Error('Start a new side thread after 32 answers.');
        return item?.turns ?? [];
      };
      const previous = conversation ? await read() : [];
      const history = previous
        .map((t) => 'Question: ' + t.question + '\nAnswer: ' + t.answer)
        .join('\n')
        .slice(-24000);
      const context = fileRefs?.length ? expandFileRefs(await this.threads.cwdOf(id), fileRefs) : '';
      const cwd = await this.threads.cwdOf(id);
      const result = await this.sessions.sideQuestion(
        id,
        question,
        history,
        context,
        tools
          ? async (name, value) => {
              if (cwd !== (await this.threads.cwdOf(id))) throw new Error('Workspace changed.');
              if (name === 'search')
                return (await this.files.search(cwd, value, 20))
                  .map((f) => f.path)
                  .filter(previewPath)
                  .join('\n');
              if (name === 'read') return (await this.files.preview(cwd, value)).text;
              throw new Error('Unsupported tool.');
            }
          : undefined,
      );
      if (conversation) {
        const db = this.database.db;
        await db.transaction(async () => {
          await read();
          await db
            .prepare('INSERT OR REPLACE INTO side_threads(thread_id,id,turns,updated) VALUES (?,?,?,?)')
            .run(id, conversation, JSON.stringify([...previous, { question, answer: result.answer }]), Date.now());
        })();
      }
      return result;
    } catch (error) {
      throw asHttp(error);
    }
  }

  history(id: string, request: TurnHistoryRequest): Promise<TurnHistory> {
    return this.threads.editNativeTree(id, () => this.moveTurn(id, request));
  }

  private async moveTurn(id: string, { direction, confirm }: TurnHistoryRequest): Promise<TurnHistory> {
    this.requireIdle(id, 'change history');
    this.snapshots.moving.add(id);
    try {
      const current = this.sessions.leafId(id);
      const undo = direction === 'undo';
      const stack = this.redo.get(id) ?? [];
      if (stack.at(-1)?.parent !== current) stack.length = 0;
      const previous = stack.at(-1);
      const leaf = undo ? current : previous?.leaf;
      const folder = await this.threads.cwdOf(id);
      const turn = leaf && (await this.snapshots.turnAt(this.sessions, id, folder, leaf));
      if (!turn || (!undo && previous?.user !== turn.entry.id)) throw new Error('Nothing to ' + direction + '.');
      const { entry, delta } = turn;
      const parent = entry.parentId ?? null;
      const pair = delta ? JSON.stringify([delta.startTree, delta.endTree, delta.files]) : '';
      if (!undo && previous?.pair !== pair) throw new Error('The saved snapshot changed or expired.');
      const revision = createHash('sha256')
        .update(JSON.stringify([id, folder, direction, entry.id, leaf, parent, pair]))
        .digest('hex');
      const prompt = userMessageText((entry['message'] as { content: string }).content);
      const result = { revision, prompt, files: delta?.files ?? [], snapshot: !!delta, applied: false };
      if (confirm === undefined) return result;
      if (confirm !== revision) throw new Error('The turn changed. Preview it again.');
      const check = () => {
        if (this.sessions.leafId(id) !== current || this.sessions.isBusy(id) || this.sessions.pendingDialogs(id).length)
          throw new Error('The thread changed. Preview it again.');
      };
      check();
      await delta?.apply(undo, check);
      try {
        check();
        const moved = await this.sessions.navigate(id, undo ? entry.id : leaf);
        if (moved.cancelled) throw new Error('Navigation cancelled.');
      } catch (error) {
        if (this.sessions.leafId(id) === current && delta?.files.length) {
          try {
            await delta.apply(!undo, check);
          } catch (rollback) {
            throw new Error(
              asHttp(error).message +
                ' File rollback failed. Inspect /changes before continuing. ' +
                asHttp(rollback).message,
              { cause: rollback },
            );
          }
        }
        throw error;
      }
      if (undo) stack.push({ user: entry.id, leaf, parent: this.sessions.leafId(id), pair });
      else stack.pop();
      if (stack.length) this.redo.set(id, stack);
      else this.redo.delete(id);
      return { ...result, applied: true };
    } catch (error) {
      throw asHttp(error);
    } finally {
      this.snapshots.moving.delete(id);
    }
  }

  /** Rows in display order with lanes (`?raw=1` asks for `raw` instead). */
  async tree(id: string): Promise<SessionTree> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const row = await this.threads.historyBinding(id);
      const engine = this.engines.resolve(row.harness);
      engine.assertHost?.();
      let tree: SessionTree;
      if (engine.historySource === 'events') {
        const history = await this.threads.savedHistory(row);
        const readOnly = RunPolicyScope.relayed.getStore() || RunPolicyScope.current() || row.origin !== 'app';
        tree = buildHistoryOutline(history.active, history.saved, readOnly ? undefined : history.revision);
      } else {
        const source = await this.threads.treeSource(id);
        tree = {
          ...buildSessionTree(withTurnTimes(source.entries), source.leafId, {
            contextWindow: await this.contextWindows(id),
          }),
          branchMode: 'native',
          revision: nativeRevision(row),
        };
      }
      if ((await this.threads.historyBinding(id)).engineRevision === row.engineRevision) return tree;
    }
    throw new ConflictException('The engine changed. Refresh the tree.');
  }

  /**
   * The model windows for the context ring: the same lookup the meter and the status bar use
   * (`PiSessionService.contextWindowLookup`, one source of truth). The tree builder is pure, so the lookup comes from here; a model pi
   * no longer knows has no window and its turns draw no ring.
   */
  private async contextWindows(id: string): Promise<ContextWindowLookup | undefined> {
    try {
      await this.threads.openSession(id);
      return this.sessions.contextWindowLookup(id);
    } catch {
      return undefined;
    }
  }

  /** The raw entries for the inspector's "Entries" view, all branches, file order. */
  async raw(id: string): Promise<{ entries: unknown[]; leafId: string | null }> {
    const source = await this.threads.treeSource(id);
    return { entries: source.entries, leafId: source.leafId };
  }

  /** The full text of a user message (the rows only carry 80 characters), for "Edit and branch". */
  async entryText(id: string, entryId: string): Promise<EntryText> {
    const row = await this.threads.historyBinding(id);
    const engine = this.engines.resolve(row.harness);
    if (engine.historySource === 'events') {
      engine.assertHost?.();
      const { path, index, message } = (await this.threads.savedHistory(row)).locate(entryId);
      return { id: entryId, role: 'user', text: portableText(message), parentId: path[index - 1]?.id ?? null };
    }
    const source = await this.threads.treeSource(id);
    const entry = source.entries.find((e) => e.id === entryId);
    if (!entry) throw new NotFoundException(`Entry ${entryId} not found.`);
    const message =
      entry.type === 'message'
        ? (entry['message'] as { role?: string; content?: string | { type: string; text?: string }[] })
        : undefined;
    const text = message?.role === 'user' ? userMessageText(message.content) : '';
    return { id: entry.id, role: message?.role ?? entry.type, text, parentId: entry.parentId ?? null };
  }

  async navigate(
    id: string,
    targetId: string,
    options: { summarize?: boolean; instructions?: string; expectedRevision?: string } = {},
  ): Promise<NavigateResult> {
    const row = await this.threads.historyBinding(id);
    if (this.engines.resolve(row.harness).historySource === 'events') {
      if (options.summarize || !options.expectedRevision)
        throw new ConflictException('Select a saved path from the tree.');
      await this.threads.selectPath(id, targetId, options.expectedRevision);
      return { cancelled: false, leafId: null };
    }
    return this.threads.editNativeTree(id, async () => {
      this.requireIdle(id, 'move along the tree');
      // The engine cannot change during a tree edit, so the thread read here is the one that moves.
      if (options.expectedRevision)
        checkRevision(options.expectedRevision, nativeRevision(await this.threads.historyBinding(id)));
      try {
        return await this.sessions.navigate(id, targetId, options);
      } catch (error) {
        throw asHttp(error);
      }
    });
  }

  async label(id: string, targetId: string, label: string | null): Promise<SessionTree> {
    await this.threads.editNativeTree(id, async () => {
      this.requireIdle(id, 'label a turn');
      try {
        this.sessions.setLabel(id, targetId, label?.trim() || undefined);
      } catch (error) {
        throw asHttp(error);
      }
    });
    return this.tree(id);
  }

  private requireIdle(id: string, what: string): void {
    if (this.snapshots.moving.has(id) || this.sessions.isBusy(id) || this.sessions.pendingDialogs(id).length > 0) {
      throw new ConflictException(`Stop the run before you ${what}.`);
    }
  }
}

function asHttp(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/not found/i.test(message)) return new NotFoundException(message);
  return new ConflictException(message);
}
