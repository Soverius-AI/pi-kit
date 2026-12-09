import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { CopilotChatUserMessage } from '@copilotkit/angular';
import type { UserMessage } from '@ag-ui/core';
import { RemoteWorkspaceStore, WorkspaceReadingPositions } from '@pi-kit/remote-workspace/data';
import { Prose } from '@pi-kit/markdown';
import { TranslocoPipe, Language } from '@pi-kit/i18n';
import { PkActivityRow, PkIcon, PkLightbox, PkLightboxService, PkScrollToLatest, PkTurn } from '@pi-kit/design-system';
import type { RemoteAttachment, RemoteTranscript } from '@pi-kit/remote-protocol';

@Component({
  selector: 'pk-workspace-transcript',
  imports: [CopilotChatUserMessage, PkActivityRow, PkIcon, PkLightbox, PkScrollToLatest, PkTurn, Prose, TranslocoPipe],
  host: { '[attr.aria-busy]': 'transcript().running' },
  template: `
    <div
      #viewport
      class="transcript-viewport"
      role="region"
      [attr.aria-label]="'cloud.workspace.transcript.messages' | transloco"
      tabindex="0"
      (scroll)="rememberScroll()"
    >
      <div
        #content
        class="conversation"
        role="log"
        [attr.aria-label]="'cloud.workspace.transcript.conversation' | transloco"
        aria-live="off"
      >
        @for (message of messages(); track message.id) {
          @if (message.role === 'tool') {
            <div class="pk-activity tool-activity">
              <pk-activity-row [tool]="message.text" [state]="message.active ? 'running' : 'done'" />
            </div>
          } @else if (message.role === 'user') {
            @let branch = branches().get(message.id);
            <pk-turn role="user">
              <copilot-chat-user-message
                [message]="userMessage(message)"
                [numberOfBranches]="branch?.count ?? 1"
                [branchIndex]="branch?.index ?? 0"
                inputClass="cloud-user-turn"
                (editMessage)="edit(message)"
                (switchToBranch)="switchBranch(message.id, $event.branchIndex)"
              >
                <ng-template #messageRenderer>
                  <span class="sr-only">{{ 'cloud.workspace.transcript.you' | transloco }}</span>
                  <div class="pk-user user-text">
                    @for (image of message.images ?? []; track $index) {
                      <button
                        class="sent-image"
                        type="button"
                        [attr.aria-label]="'cloud.workspace.transcript.viewImage' | transloco"
                        (click)="preview(image)"
                      >
                        <img [src]="source(image)" [alt]="'cloud.workspace.transcript.image' | transloco" />
                      </button>
                    }
                    {{ message.text }}
                  </div>
                </ng-template>
                <ng-template #editButton>
                  @if (branch && !readOnly()) {
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs btn-square"
                      [attr.aria-label]="'cloud.workspace.transcript.branch' | transloco"
                      [title]="'cloud.workspace.transcript.branch' | transloco"
                      [disabled]="busy()"
                      (click)="edit(message)"
                    >
                      <pk-icon name="pencil" size="14" />
                    </button>
                  }
                </ng-template>
                <ng-template #branchNavigation>
                  @if (branch && branch.count > 1) {
                    <div
                      class="branch-navigation"
                      role="group"
                      [attr.aria-label]="'cloud.workspace.transcript.branches' | transloco"
                    >
                      <button
                        class="btn btn-ghost btn-xs btn-square"
                        type="button"
                        [attr.aria-label]="'cloud.workspace.transcript.previousBranch' | transloco"
                        [disabled]="!branch.previous || busy() || readOnly()"
                        (click)="switchBranch(message.id, branch.index - 1)"
                      >
                        <pk-icon name="chevron-left" size="14" />
                      </button>
                      <span>{{ branch.index + 1 }} / {{ branch.count }}</span>
                      <button
                        class="btn btn-ghost btn-xs btn-square"
                        type="button"
                        [attr.aria-label]="'cloud.workspace.transcript.nextBranch' | transloco"
                        [disabled]="!branch.next || busy() || readOnly()"
                        (click)="switchBranch(message.id, branch.index + 1)"
                      >
                        <pk-icon name="chevron-right" size="14" />
                      </button>
                    </div>
                  }
                </ng-template>
              </copilot-chat-user-message>
            </pk-turn>
          } @else {
            <pk-turn role="pi">
              <span class="sr-only">{{ 'cloud.common.assistant' | transloco }}</span>
              <pk-prose
                [text]="message.text"
                [streaming]="streamingId() === message.id"
                [renderDiagrams]="false"
                images="local"
              />
              @if (streamingId() !== message.id) {
                <button
                  class="btn btn-ghost btn-xs copy"
                  type="button"
                  [attr.aria-label]="'cloud.workspace.transcript.copyResponse' | transloco"
                  (click)="copy(message.text)"
                >
                  {{ 'cloud.common.copy' | transloco }}
                </button>
              }
            </pk-turn>
          }
        } @empty {
          @if (!transcript().running) {
            <p class="empty">{{ 'cloud.workspace.transcript.empty' | transloco }}</p>
          }
        }
        @if (transcript().running && !streamingId()) {
          <span
            class="loading loading-dots loading-sm text-primary"
            role="status"
            [attr.aria-label]="'cloud.workspace.transcript.working' | transloco"
          ></span>
        }
      </div>
    </div>
    @if (!pinned() && messages().length) {
      <pk-scroll-to-latest
        class="latest"
        [label]="'chat.chatPage.scrollToBottom' | transloco"
        [text]="'chat.chatPage.latest' | transloco"
        (pressed)="jumpToLatest()"
      />
    }
    <pk-lightbox />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      position: relative;
      min-width: 0;
      min-height: 0;
    }
    .transcript-viewport {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior-y: contain;
      padding-inline: clamp(1rem, 3vw, 2rem);
    }
    .transcript-viewport:focus-visible {
      outline-offset: -2px;
    }
    .latest {
      position: absolute;
      inset-block-end: 0.5rem;
      inset-inline-start: 50%;
      transform: translateX(-50%);
      z-index: 1;
    }
    .conversation {
      width: min(100%, 56rem);
      margin-inline: auto;
      padding-block: 1.5rem;
    }
    .user-text {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    pk-turn:not(:first-child) {
      margin-top: 1.25rem;
    }
    .branch-navigation {
      display: flex;
      align-items: center;
      gap: 0.125rem;
      font-size: 0.75rem;
      color: var(--pk-muted);
    }
    .sent-image {
      display: block;
      margin-block: 0.25rem;
      cursor: zoom-in;
    }
    .sent-image img {
      max-width: min(100%, 16rem);
      max-height: 12rem;
      object-fit: contain;
      border-radius: 0.5rem;
    }
    .tool-activity {
      margin-block: 0.375rem;
    }
    .copy {
      color: var(--pk-muted);
      margin-top: 0.25rem;
    }
    .empty {
      color: var(--pk-muted);
    }
  `,
})
export class WorkspaceTranscript {
  readonly thread = input.required<string>();
  readonly transcript = input.required<RemoteTranscript>();
  readonly readOnly = input(false);
  readonly composingBranch = output();
  private readonly workspace = inject(RemoteWorkspaceStore);
  private readonly lightbox = inject(PkLightboxService);
  private readonly language = inject(Language);
  protected readonly busy = computed(
    () => this.workspace.commandPending() || this.transcript().running || !!this.transcript().interrupt,
  );
  protected readonly branches = computed(() => new Map(this.workspace.branches().map((branch) => [branch.id, branch])));
  protected readonly messages = computed(() =>
    this.transcript().messages.filter((message) => message.text.trim() || !!message.images?.length),
  );
  protected readonly streamingId = computed(() => {
    const last = this.messages().at(-1);
    return this.transcript().running && last?.role === 'assistant' ? last.id : undefined;
  });
  private readonly positions = inject(WorkspaceReadingPositions);
  private readonly viewport = viewChild.required<ElementRef<HTMLElement>>('viewport');
  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');
  protected readonly pinned = signal(true);
  private positionKey = '';
  private followedTop = 0;

  constructor() {
    const destroy = inject(DestroyRef);
    afterRenderEffect(() => {
      const key = `${this.workspace.host()}/${this.thread()}`;
      this.transcript();
      const viewport = this.viewport().nativeElement;
      if (this.positionKey !== key) {
        this.positionKey = key;
        const saved = this.positions.get(key);
        this.pinned.set(saved?.pinned ?? true);
        if (saved && !saved.pinned) viewport.scrollTop = saved.top;
      }
      if (untracked(this.pinned)) this.followLatest(viewport);
    });
    afterNextRender(() => {
      const viewport = this.viewport().nativeElement;
      const resize = new ResizeObserver(() => {
        if (this.pinned()) this.followLatest(viewport);
        else this.rememberScroll();
      });
      resize.observe(viewport);
      resize.observe(this.content().nativeElement);
      destroy.onDestroy(() => resize.disconnect());
    });
  }

  protected jumpToLatest(): void {
    const viewport = this.viewport().nativeElement;
    this.pinned.set(true);
    this.followLatest(viewport);
    this.rememberScroll();
    viewport.focus({ preventScroll: true });
  }

  private followLatest(viewport: HTMLElement): void {
    viewport.scrollTop = viewport.scrollHeight;
    this.followedTop = viewport.scrollTop;
  }

  protected userMessage(message: RemoteTranscript['messages'][number]): UserMessage {
    return { id: message.id, role: 'user', content: message.text };
  }

  protected edit(message: RemoteTranscript['messages'][number]): void {
    if (this.busy() || this.readOnly() || !this.branches().has(message.id)) return;
    this.workspace.beginBranch(message.id, message.text, message.images);
    this.composingBranch.emit();
  }

  protected switchBranch(id: string, index: number): void {
    if (this.busy() || this.readOnly()) return;
    const branch = this.branches().get(id);
    if (!branch) return;
    const target = index < branch.index ? branch.previous : index > branch.index ? branch.next : undefined;
    if (target) void this.workspace.switchBranch(target);
  }

  protected source(image: RemoteAttachment): string {
    return `data:${image.mimeType};base64,${image.data}`;
  }

  protected preview(image: RemoteAttachment): void {
    this.lightbox.open({ src: this.source(image), caption: this.language.t('cloud.workspace.transcript.image') });
  }

  protected rememberScroll(): void {
    const { scrollHeight, scrollTop, clientHeight } = this.viewport().nativeElement;
    const pinned = scrollHeight - scrollTop - clientHeight < 4 || (this.pinned() && scrollTop >= this.followedTop);
    this.pinned.set(pinned);
    if (this.positionKey) this.positions.save(this.positionKey, { top: scrollTop, pinned });
  }

  protected copy(text: string): void {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  }
}
