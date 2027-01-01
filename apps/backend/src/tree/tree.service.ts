import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { buildSessionTree, type ContextWindowLookup, userMessageText } from '@pi-kit/pi-adapter';
import type { EntryText, NavigateResult, SessionTree } from '@pi-kit/protocol';
import { EngineRegistry } from '../agui/engines/engine-registry';
import { PiSessionService } from '../pi/pi-session.service';
import { ThreadsService } from '../threads/threads.service';
import { RunPolicyScope } from '../pi/run-policy';
import { checkRevision, nativeRevision } from '../threads/saved-history';
import { buildHistoryOutline } from './history-outline';
import { withTurnTimes } from '../threads/branched-history';
import { portableText } from '../threads/transcript';

/**
 * The session graph: reads the thread's tree and moves along it. The transcript
 * follows a leaf change through `PiSessionService.onTreeChanged`, which `PiAgentRunner` turns into a snapshot in
 * the replay log; nothing here talks to AG-UI.
 */
@Injectable()
export class TreeService {
  constructor(
    private readonly threads: ThreadsService,
    private readonly sessions: PiSessionService,
    private readonly engines: EngineRegistry,
  ) {}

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
    if (this.sessions.isStreaming(id) || this.sessions.pendingDialogs(id).length > 0) {
      throw new ConflictException(`Stop the run before you ${what}.`);
    }
  }
}

function asHttp(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/not found/i.test(message)) return new NotFoundException(message);
  return new ConflictException(message);
}
