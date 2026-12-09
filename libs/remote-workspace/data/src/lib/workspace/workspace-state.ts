import type { ModelList } from '@pi-kit/protocol';
import type { CloudMessage } from '@pi-kit/remote-cloud-http';
import {
  REMOTE_CHAT_MESSAGE_CHARS,
  REMOTE_COMMAND_RETRY_WINDOW_MS,
  REMOTE_TRANSCRIPT_MESSAGES,
  type RemoteAttachment,
  type RemoteBranches,
  type RemoteChatUpdate,
  type RemoteCommand,
  type RemoteDialogAnswer,
  type RemoteOverview,
  type RemoteTranscript,
} from '@pi-kit/remote-protocol';
import type { WorkspaceAccess } from '../workspace-api';

export type HostScope = { access: WorkspaceAccess; host: string; controller: AbortController; onExpired: () => void };
export type ThreadScope = HostScope & { thread: string; threadController: AbortController };
export type ThreadAction =
  | Omit<Extract<RemoteCommand, { type: 'prompt' }>, 'operationId' | 'threadId'>
  | { type: 'answer'; interruptId: string; answer: RemoteDialogAnswer }
  | { type: 'setModel'; provider: string; modelId: string }
  | { type: 'switchBranch'; target: string }
  | Omit<Extract<RemoteCommand, { type: 'stop' }>, 'threadId'>;
export type DraftImage = RemoteAttachment & { id: string; name: string; bytes: number };
export type BranchDraft = { id: string; turn: number };
export type CommandClaim = { id: string; settle: () => void };

type CommandAttempt = { id: string; intent: string; expiresAt: number };

export const blankThread = {
  thread: '',
  draft: '',
  transcript: null as RemoteTranscript | null,
  transcriptError: null as CloudMessage | null,
  commandError: null as CloudMessage | null,
  commandPending: false,
  images: [] as readonly DraftImage[],
  branchDraft: null as BranchDraft | null,
  branches: [] as RemoteBranches,
  catalog: null as ModelList | null,
  modelsError: null as CloudMessage | null,
  attachmentError: null as CloudMessage | null,
};

export const initialWorkspace = {
  host: '',
  overview: null as RemoteOverview | null,
  error: null as CloudMessage | null,
  ...blankThread,
};

export class WorkspacePolicy {
  static readonly reconnectDelayMs = 2000;
  static readonly transcriptPollMs = 2100;
  static readonly imageThreads = 12;

  static pause(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener('abort', finish, { once: true });
    });
  }
}

export class WorkspaceTranscript {
  static update(transcript: RemoteTranscript | null, frame: RemoteChatUpdate): RemoteTranscript | null {
    if (frame.type === 'snapshot') return frame.transcript;
    if (!transcript) return transcript;
    if (frame.type === 'run') return { ...transcript, running: frame.running, runId: frame.runId };
    const id = frame.type === 'message' ? frame.message.id : frame.id;
    const index = transcript.messages.findIndex((message) => message.id === id);
    if (index < 0 && frame.type === 'text') return transcript;
    const messages = transcript.messages.slice();
    if (frame.type === 'message') {
      if (index < 0) messages.push(frame.message);
      else if (frame.message.text) messages[index] = frame.message;
    } else {
      const message = messages[index];
      messages[index] = { ...message, text: (message.text + frame.delta).slice(-REMOTE_CHAT_MESSAGE_CHARS) };
    }
    return { ...transcript, messages: messages.slice(-REMOTE_TRANSCRIPT_MESSAGES) };
  }
}

export class CommandAttempts {
  static readonly refusals: readonly number[] = [400, 401, 403, 404];

  private readonly attempts = new Map<string, CommandAttempt>();

  claim(key: string, intent: string): CommandClaim {
    const now = Date.now();
    for (const [attemptKey, attempt] of this.attempts) {
      if (attempt.expiresAt <= now) this.attempts.delete(attemptKey);
    }
    const previous = this.attempts.get(key);
    const attempt =
      previous?.intent === intent
        ? previous
        : { id: crypto.randomUUID(), intent, expiresAt: now + REMOTE_COMMAND_RETRY_WINDOW_MS };
    this.attempts.set(key, attempt);
    return {
      id: attempt.id,
      settle: () => {
        if (this.attempts.get(key) === attempt) this.attempts.delete(key);
      },
    };
  }

  clear(): void {
    this.attempts.clear();
  }
}

export class WorkspaceScopes {
  host: HostScope | undefined;
  thread: ThreadScope | undefined;

  static key({ host, thread }: ThreadScope): string {
    return `${host}/${thread}`;
  }

  currentHost(scope: HostScope): boolean {
    return this.host === scope && !scope.controller.signal.aborted;
  }

  currentThread(scope: ThreadScope): boolean {
    return this.thread === scope && !scope.threadController.signal.aborted;
  }

  openHost(access: WorkspaceAccess, host: string, onExpired: () => void): HostScope {
    const scope = { access, host, controller: new AbortController(), onExpired };
    this.host = scope;
    return scope;
  }

  openThread(thread: string): ThreadScope | undefined {
    if (!this.host || !this.currentHost(this.host)) return undefined;
    const scope = { ...this.host, thread, threadController: new AbortController() };
    this.thread = scope;
    return scope;
  }

  closeThread(): void {
    this.thread?.threadController.abort();
    this.thread = undefined;
  }

  closeHost(): void {
    this.host?.controller.abort();
    this.host = undefined;
  }
}

export class WorkspaceDrafts {
  private texts = new Map<string, string>();
  private readonly images = new Map<string, readonly DraftImage[]>();
  private readonly branches = new Map<string, BranchDraft>();
  private held: { owner: string; texts: Map<string, string> } | undefined;

  text(key: string): string {
    return this.texts.get(key) ?? '';
  }

  imagesOf(key: string): readonly DraftImage[] {
    return this.images.get(key) ?? [];
  }

  branch(key: string): BranchDraft | null {
    return this.branches.get(key) ?? null;
  }

  setText(key: string, value: string): void {
    if (value) this.texts.set(key, value);
    else this.texts.delete(key);
  }

  setImages(key: string, images: readonly DraftImage[]): void {
    this.images.delete(key);
    if (!images.length) return;
    if (this.images.size >= WorkspacePolicy.imageThreads) {
      const oldest = this.images.keys().next().value;
      if (oldest) this.images.delete(oldest);
    }
    this.images.set(key, images);
  }

  setBranch(key: string, branch: BranchDraft | null): void {
    if (branch) this.branches.set(key, branch);
    else this.branches.delete(key);
  }

  sent(key: string, text: string): () => boolean {
    const texts = this.texts;
    const images = this.images.get(key);
    return () => {
      if (this.texts !== texts || this.text(key).trim() !== text || this.images.get(key) !== images) return false;
      this.texts.delete(key);
      this.branches.delete(key);
      this.images.delete(key);
      return true;
    };
  }

  forget(): void {
    this.texts = new Map();
    this.images.clear();
    this.branches.clear();
    this.held = undefined;
  }

  suspend(owner: string): void {
    const texts = this.texts;
    this.forget();
    this.held = { owner, texts };
  }

  resume(owner: string): boolean {
    const held = this.held;
    this.held = undefined;
    if (held?.owner !== owner) return false;
    this.texts = held.texts;
    return true;
  }
}
