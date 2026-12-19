import { AsyncLocalStorage } from 'node:async_hooks';
import type { ToolInfo } from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };
import { RoomOperationSchema } from '@pi-kit/protocol';
import type { RoomPlaybooksRepository } from '../db/room-playbooks.repository';
import type { RoomsRepository } from '../db/rooms.repository';
import { readOnlyTool, type ReadOnlyMode, type ToolDecision, type ToolGate, type ToolSession } from '../pi/tool-gate';
import { ReadOnlyTools } from '../pi/read-only-tools';
import { fingerprint } from '../pi/mcp-identity';
import type { RoomReadCall, RoomPermissionsService } from './room-permissions.service';
import { RoomQuestions } from './room-questions';

interface Turn {
  roomId: string;
  threadId: string;
  active: boolean;
  stopped: boolean;
  onMiss?: (reason: string, state?: 'review' | 'failed') => void;
}

/** One host-owned scope for the live lead, including any interrupted owner dialog. */
export class RoomToolGate implements ToolGate {
  private readonly current = new AsyncLocalStorage<Turn>();

  constructor(
    private readonly rooms: Pick<RoomsRepository, 'isLead' | 'roomOfLead'>,
    private readonly consults: Pick<RoomPlaybooksRepository, 'isConsultThread'>,
    private readonly permissions: Pick<RoomPermissionsService, 'resolve' | 'registry' | 'check' | 'blocked'>,
  ) {}

  async mode(threadId: string): Promise<ReadOnlyMode | undefined> {
    if (await this.rooms.isLead(threadId)) return 'ask-owner';
    return (await this.consults.isConsultThread(threadId)) ? 'refuse' : undefined;
  }

  scope(threadId: string) {
    const turn = this.current.getStore();
    return turn?.active && !turn.stopped && turn.threadId === threadId ? turn : undefined;
  }

  stopped() {
    return this.current.getStore()?.stopped === true;
  }

  async run<T>(roomId: string, threadId: string, work: () => Promise<T>, onMiss?: Turn['onMiss']): Promise<T> {
    const turn: Turn = { roomId, threadId, active: true, stopped: false, onMiss };
    try {
      return await this.current.run(turn, work);
    } finally {
      turn.active = false;
    }
  }

  async decide(session: ToolSession, mode: ReadOnlyMode, tool: ToolInfo, input: unknown): Promise<ToolDecision> {
    const { threadId } = session;
    const block = { kind: 'block' } as const;
    const turn = this.scope(threadId);
    const mcp = tool.name.startsWith('mcp__');
    if (mode === 'ask-owner' && !turn)
      return mcp ? { kind: 'block', reason: 'Start this request from the room so its owner can answer.' } : block;
    const alias = mcp ? tool.namespace?.aliases?.[0] : undefined;
    const live = alias ? session.resolve(alias, tool.name) : undefined;
    const original = live?.name ?? tool.name;
    const route = alias && live ? await this.permissions.resolve(alias, original) : undefined;
    const eligible =
      !tool.reachesTools &&
      (mcp
        ? !!route && route.connection === live?.connection && tool.sourceInfo?.scope !== 'project'
        : tool.sourceInfo?.scope === 'user' && ReadOnlyTools.isExtension(original));
    const direct =
      eligible &&
      !route?.dispatcher &&
      readOnlyTool(
        tool.annotations,
        !!alias &&
          !route?.mixed &&
          tool.annotations?.readOnlyHint === undefined &&
          (await this.permissions.registry.readOnlyServers()).has(alias),
      );
    if (mode === 'refuse') {
      return mcp && direct && (await this.mode(threadId)) === 'refuse' ? { kind: 'allow' } : block;
    }
    if (!turn || (await this.rooms.roomOfLead(threadId)) !== turn.roomId) return block;
    if (!mcp && !eligible) return block;
    const items = eligible ? route?.dispatcher?.decode(input, tool.parameters) : undefined;
    const base = { server: alias ?? null, tool: original };
    const schema = fingerprint([tool.parameters, mcp ? undefined : tool.sourceInfo?.path]);
    const call = { schema, connection: live?.connection };
    // Display the listed name even for one-time direct calls. Nested operations supply their own.
    const title = eligible && !route?.dispatcher && live?.title ? { title: live.title } : {};
    const calls: RoomReadCall[] =
      items?.map(({ operation, ...item }) => ({
        ...call,
        ...item,
        read: { ...base, operation },
      })) ?? (direct ? [{ ...call, ...title, read: base }] : []);
    const operations = [...new Set(items?.map((item) => item.operation))];
    const blocked = () => this.permissions.blocked(turn.roomId, base.server, mcp ? live?.name : original, operations);
    const denied = await blocked();
    const result =
      !denied && calls.length && calls.every((c) => RoomOperationSchema.safeParse(c.read).success)
        ? await this.permissions.check(turn.roomId, calls)
        : 'ask';
    if (this.scope(threadId) !== turn) return block;
    if (result === 'allow') return { kind: 'allow' };
    const names = operations.join(', ') || original;
    if (turn.onMiss || result === 'unavailable') {
      const label = names.replace(/[^a-zA-Z0-9_,. -]/g, '').slice(0, 160);
      const reason =
        result === 'unavailable'
          ? `Could not verify ${label}. Check the connector or try again later. Room permissions are unchanged.`
          : (denied ? 'Blocked by room policy: ' : 'Needs approval: ') +
            label +
            '. Review Tool permissions before running again.';
      if (!turn.onMiss) return { kind: 'block', reason };
      turn.stopped = true;
      turn.onMiss(reason, result === 'unavailable' ? 'failed' : 'review');
      return { kind: 'review', reason };
    }
    if (denied || (!mcp && result === 'ask')) return block;
    const question = RoomQuestions.approval({ server: alias, tool: original, operations, ...title }, input, result);
    if (!question)
      return { kind: 'block', reason: 'Too much to review in one approval. Shorten or split the request.' };
    const request = fingerprint(input);
    let used = false;
    return {
      kind: 'ask',
      question,
      remember: result !== 'ask',
      accept: async (save) => {
        if (used) return false;
        used = true;
        if (this.scope(threadId) !== turn || fingerprint(input) !== request) return false;
        if ((await this.rooms.roomOfLead(threadId)) !== turn.roomId || this.scope(threadId) !== turn) return false;
        if (alias && live && session.resolve(alias, tool.name)?.connection !== live.connection) return false;
        if (result === 'ask') return !save && !(await blocked()) && this.scope(threadId) === turn;
        const revision = typeof result === 'object' ? result.revision : undefined;
        return (
          (await this.permissions.check(turn.roomId, calls, { save, revision })) === 'allow' &&
          this.scope(threadId) === turn
        );
      },
    };
  }
}
