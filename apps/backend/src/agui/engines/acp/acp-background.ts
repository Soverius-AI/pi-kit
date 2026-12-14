import { randomUUID } from 'node:crypto';
import {
  BackgroundWork,
  RequestPermissionSubject,
  SessionUpdate,
  type RequestPermissionRequest,
} from '@agentclientprotocol/sdk/experimental/v2';
import type { AcpTask } from '@pi-kit/protocol';
import type { NativeWork } from './acp-driver';

interface Job {
  owner: string;
  work: NativeWork;
  task: AcpTask;
  listed: boolean;
  output?: Buffer;
}

/** State snapshots decide which tools and terminals run independently. Updates can precede their first listing. */
export class AcpBackground {
  private readonly jobs = new Map<string, Job>();

  private get(owner: string, work: NativeWork, parentId?: string): Job {
    const key = JSON.stringify([owner, work.kind, work.id]);
    const known = this.jobs.get(key);
    if (known) return known;
    const job: Job = {
      owner,
      work,
      listed: false,
      task: {
        id: randomUUID(),
        parentId,
        kind: work.kind,
        state: 'unknown',
        canCancel: false,
        entries: [],
        permissions: [],
      },
    };
    this.jobs.set(key, job);
    if (this.jobs.size > 80) {
      for (const [key, item] of this.jobs) {
        if (!item.listed && !item.task.permissions.length) this.jobs.delete(key);
        if (this.jobs.size <= 64) break;
      }
    }
    return job;
  }

  get visible() {
    return [...this.jobs.values()].filter((job) => job.listed || job.task.permissions.length);
  }
  permission(request: RequestPermissionRequest) {
    const subject = request.subject;
    if (!subject) return;
    const toolId = RequestPermissionSubject.isToolCall(subject)
      ? subject.toolCall.toolCallId
      : RequestPermissionSubject.isCommand(subject)
        ? subject.toolCallId
        : undefined;
    const terminalId = RequestPermissionSubject.isCommand(subject) ? subject.terminalId : undefined;
    return this.visible.find(
      ({ owner, work }) => owner === request.sessionId && work.id === (work.kind === 'terminal' ? terminalId : toolId),
    )?.task;
  }

  update(owner: string, parentId: string | undefined, update: SessionUpdate) {
    if (SessionUpdate.isStateUpdate(update) && Array.isArray(update.background)) {
      const listed = new Set<Job>();
      for (const work of update.background) {
        if (BackgroundWork.isToolCall(work))
          listed.add(this.get(owner, { kind: 'tool_call', id: work.toolCallId }, parentId));
        if (BackgroundWork.isTerminal(work))
          listed.add(this.get(owner, { kind: 'terminal', id: work.terminalId }, parentId));
      }
      let changed = false;
      for (const job of this.jobs.values()) {
        if (job.owner !== owner || job.listed === listed.has(job)) continue;
        changed = true;
        job.listed = listed.has(job);
        job.task.state = job.listed ? 'running' : 'idle';
      }
      return changed;
    }
    if (SessionUpdate.isToolCallUpdate(update)) {
      const job = this.get(owner, { kind: 'tool_call', id: update.toolCallId }, parentId);
      if (update.title !== undefined || !job.task.title)
        job.task.title = update.title ?? update.name ?? update.kind ?? 'Tool';
      if (update.capabilities !== undefined) job.task.canCancel = !!update.capabilities?.cancel;
      if (update.rawInput !== undefined)
        job.task.description = update.rawInput == null ? undefined : JSON.stringify(update.rawInput).slice(0, 2000);
      if (['failed', 'cancelled', 'completed'].includes(update.status ?? '')) job.task.canCancel = false;
      return job.listed;
    }
    if (SessionUpdate.isTerminalUpdate(update) || SessionUpdate.isTerminalOutputChunk(update)) {
      const job = this.get(owner, { kind: 'terminal', id: update.terminalId }, parentId);
      if (update.sessionUpdate === 'terminal_update') {
        if (update.command !== undefined) job.task.title = update.command ?? 'Terminal';
        if (update.output !== undefined) job.output = Buffer.from(update.output?.data ?? '', 'base64').subarray(-4000);
        if (update.capabilities !== undefined) job.task.canCancel = !!update.capabilities?.cancel;
        if (update.exitStatus) job.task.canCancel = false;
      } else
        job.output = Buffer.concat([job.output ?? Buffer.alloc(0), Buffer.from(update.data, 'base64')]).subarray(-4000);
      if (job.output) job.task.entries = [{ id: 'output', kind: 'text', text: job.output.toString() }];
      return job.listed;
    }
    return false;
  }
}
