import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PiSessionEntry } from '@pi-kit/pi-adapter';
import { redact } from '@pi-kit/protocol';
import type { RemoteTransferCommand, RemoteTransferImport, RemoteTransferResult } from '@pi-kit/remote-protocol';
import { basename } from 'node:path';
import { MetaRepository } from '../db/meta.repository';
import { RedactionService } from '../db/redaction.service';
import { ThreadsRepository } from '../db/threads.repository';
import { PiSessionService } from '../pi/pi-session.service';
import type { ImportedMessage } from '../pi/session-files';
import { TrustService } from '../pi/trust.service';
import { ThreadStatusService } from '../threads/thread-status.service';
import { ThreadsService } from '../threads/threads.service';
import { workFolderOf } from '../threads/work-folder';
import { TransferCheckout } from './transfer-checkout';
import { TransferImport } from './transfer-import';

@Injectable()
export class SessionTransferService {
  static readonly historyBytes = 42_000;
  static readonly messageLimit = 100;
  static readonly messageLength = 6000;
  static readonly SOURCE_CHANGES_UNKNOWN =
    'Git did not report the changes of the source checkout in time. Try the transfer again.';
  static readonly DESTINATION_CHANGES_UNKNOWN =
    'Git did not report the changes of the destination checkout in time. Try the transfer again.';
  private readonly imports = new Map<string, { fingerprint: string; receipt: Promise<RemoteTransferResult> }>();

  constructor(
    private readonly rows: ThreadsRepository,
    private readonly threads: ThreadsService,
    private readonly sessions: PiSessionService,
    private readonly states: ThreadStatusService,
    private readonly meta: MetaRepository,
    private readonly redaction: RedactionService,
    private readonly trust: TrustService,
  ) {}

  async execute(command: RemoteTransferCommand): Promise<RemoteTransferResult> {
    switch (command.type) {
      case 'transferInspect':
        return { status: 'transferSource', source: (await this.history(command.threadId)).source };
      case 'transferRead': {
        const history = await this.history(command.threadId);
        if (history.source.checkpoint !== command.checkpoint)
          throw new ConflictException('The source session changed. Check the transfer again.');
        return { status: 'transferHistory', history };
      }
      case 'transferCheckout': {
        const checkout = await this.destination(command.repository);
        return { status: 'transferCheckout', checkout: { key: checkout.key, project: checkout.project } };
      }
      case 'transferImport':
        return this.receive(command.input);
    }
  }

  private async history(id: string) {
    const row = await this.rows.get(id);
    if (!row) throw new NotFoundException('The source session is unavailable.');
    if (!row.sessionPath) throw new ConflictException('Only Pi sessions support conversation transfer.');
    const state = await this.states.stateOf(row);
    if (state.activity === 'waiting' || state.agentQuestions?.length || this.sessions.pendingDialogs(id).length)
      throw new ConflictException('Resolve pending approvals on the source session before copying it.');
    if (state.activity === 'running' || this.sessions.isBusy(id))
      throw new ConflictException('Wait for the source run to finish before copying it.');
    const cwd = workFolderOf(row);
    const git = await TransferCheckout.identify(cwd);
    if (!git) throw new ConflictException('The source needs a Git checkout with a network origin and a commit.');
    const tree = await this.sessions.treeSource(id, row.sessionPath, row.leafId ?? undefined);
    const branch = SessionTransferService.branchMessages(tree.entries, tree.leafId);
    if (!branch.length) throw new ConflictException('The source has no text conversation to copy.');
    const mask = (text: string) => redact(text, this.redaction.extraPatterns());
    const messages: ImportedMessage[] = [];
    let remaining = SessionTransferService.historyBytes;
    let shortened = 0;
    for (const entry of branch) {
      const redacted = mask(entry.text);
      const message = { ...entry, text: redacted.slice(-SessionTransferService.messageLength) };
      const size = Buffer.byteLength(JSON.stringify(message)) + 1;
      if (size > remaining || messages.length >= SessionTransferService.messageLimit) break;
      remaining -= size;
      if (message.text.length < redacted.length) shortened++;
      messages.push(message);
    }
    messages.reverse();
    const changes = await TransferCheckout.changes(cwd);
    if (!changes) throw new ConflictException(SessionTransferService.SOURCE_CHANGES_UNKNOWN);
    if (changes === 'dirty')
      throw new ConflictException(
        'The source has uncommitted changes. Commit or stash them before copying the session.',
      );
    const current = await TransferCheckout.identify(cwd);
    const latest = await this.rows.get(id);
    const latestTree =
      latest?.sessionPath && (await this.sessions.treeSource(id, latest.sessionPath, latest.leafId ?? undefined));
    if (
      this.sessions.isBusy(id) ||
      this.sessions.pendingDialogs(id).length ||
      current?.commit !== git.commit ||
      current.repository !== git.repository ||
      !latest ||
      workFolderOf(latest) !== cwd ||
      !latestTree ||
      latestTree.leafId !== tree.leafId
    )
      throw new ConflictException('The source session or checkout changed. Check the transfer again.');
    const snapshot = {
      repository: git.repository,
      commit: git.commit,
      title: mask(row.title?.trim() || 'Continued session').slice(0, 160),
      summary: mask(state.summary || row.lastLine || '').slice(0, 800),
      messages: messages.length,
      omitted: branch.length - messages.length,
      shortened,
    };
    return {
      source: { ...snapshot, checkpoint: TransferCheckout.digest(JSON.stringify([tree.leafId, snapshot, messages])) },
      messages,
    };
  }

  private async destination(expected: { repository: string; commit: string }, selected?: string) {
    const workspaces = (await this.meta.listWorkspaces()).filter(
      (workspace) => !workspace.hidden && (!selected || TransferCheckout.digest(workspace.cwd) === selected),
    );
    const matches: { key: string; cwd: string; project: string }[] = [];
    for (let offset = 0; offset < workspaces.length; offset += 6) {
      const checks = await Promise.all(
        workspaces.slice(offset, offset + 6).map(async (workspace) => {
          const git = await TransferCheckout.identify(workspace.cwd);
          if (git?.repository !== expected.repository || git.commit !== expected.commit) return;
          return {
            key: TransferCheckout.digest(workspace.cwd),
            cwd: workspace.cwd,
            project: (workspace.name || basename(workspace.cwd) || 'Project').slice(0, 120),
          };
        }),
      );
      for (const match of checks) if (match) matches.push(match);
    }
    if (matches.length !== 1)
      throw new ConflictException(
        matches.length
          ? 'The destination has several matching projects.'
          : 'The destination needs an open project at the same repository and commit.',
      );
    const checkout = matches[0];
    const changes = await TransferCheckout.changes(checkout.cwd);
    if (!changes) throw new ConflictException(SessionTransferService.DESTINATION_CHANGES_UNKNOWN);
    if (changes === 'dirty')
      throw new ConflictException(
        'The destination has uncommitted changes. Commit or stash them before copying the session.',
      );
    if ((await this.trust.state(checkout.cwd)).status !== 'trusted')
      throw new ConflictException('Review the destination project trust in pi-kit before copying the session.');
    return checkout;
  }

  private async receive(input: RemoteTransferImport): Promise<RemoteTransferResult> {
    const fingerprint = TransferCheckout.digest(JSON.stringify(input));
    const existing = this.imports.get(input.id);
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        throw new ConflictException('This transfer belongs to another session.');
      return existing.receipt;
    }
    const receipt = this.importOnce(input, fingerprint).finally(() => this.imports.delete(input.id));
    this.imports.set(input.id, { fingerprint, receipt });
    return receipt;
  }

  private async importOnce(input: RemoteTransferImport, fingerprint: string): Promise<RemoteTransferResult> {
    const { history, id } = input;
    const checkout = await this.destination(history.source, input.checkout);
    const summary = [
      `Handoff from another pi-kit remote at commit ${history.source.commit.slice(0, 12)}.`,
      history.source.summary,
    ]
      .filter(Boolean)
      .join('\n\n');
    const messages = [...history.messages, { role: 'assistant' as const, text: summary, timestamp: Date.now() }];
    const imported = await TransferImport.publish(id, checkout.cwd, history.source.title, messages, {
      fingerprint,
      source: input.sourceHost,
      thread: input.sourceThread,
      checkpoint: history.source.checkpoint,
      summary: history.source.summary,
    });
    const indexed = await this.rows.get(id);
    if (indexed && indexed.sessionPath !== imported.path)
      throw new ConflictException('The transfer ID belongs to another session.');
    if (!indexed?.baseSource) await this.threads.adopt(imported);
    return { status: 'transferComplete', receipt: { thread: id, title: history.source.title } };
  }

  private static branchMessages(entries: PiSessionEntry[], leaf: string | null): ImportedMessage[] {
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const messages: ImportedMessage[] = [];
    for (let remaining = entries.length; leaf && remaining > 0; remaining--) {
      const entry = byId.get(leaf);
      if (!entry) break;
      leaf = entry.parentId ?? null;
      const value = entry['message'];
      if (entry.type !== 'message' || !value || typeof value !== 'object') continue;
      const { role, content, timestamp } = value as { role?: unknown; content?: unknown; timestamp?: unknown };
      if (role !== 'user' && role !== 'assistant') continue;
      const text =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .filter((part) => part?.type === 'text' && typeof part.text === 'string')
                .map((part) => part.text)
                .join('\n')
            : '';
      if (!text.trim()) continue;
      const at = typeof timestamp === 'number' ? timestamp : Date.parse(entry.timestamp ?? '');
      messages.push({ role, text, timestamp: Number.isSafeInteger(at) && at >= 0 ? at : 0 });
    }
    return messages;
  }
}
