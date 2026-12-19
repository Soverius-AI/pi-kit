import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import {
  RoomOperationSchema,
  roomActionLabel,
  roomOperationKey,
  type RoomOperation,
  type RoomOperationSource,
} from '@pi-kit/protocol';
import { RoomPermissionsStore } from '@pi-kit/rooms/data';
import { RoomDialog } from './room-dialog';

@Component({
  selector: 'pk-room-permissions',
  imports: [RoomDialog, TranslocoPipe],
  providers: [RoomPermissionsStore],
  template: `
    <pk-room-dialog
      class="stack-actions"
      [title]="'rooms.permissions.title' | transloco"
      [closeLabel]="'rooms.assistant.close' | transloco"
      [busy]="panel.busy()"
      [error]="panel.error()"
      (closed)="closed.emit()"
    >
      @if (!store.preview()) {
        <p class="hint">{{ 'rooms.permissions.hint' | transloco }}</p>
      }
      @if (panel.status(); as status) {
        <div class="editor">
          <label
            >{{ 'rooms.permissions.source' | transloco }}
            <select
              #selector
              data-testid="room-read-source"
              [disabled]="panel.busy()"
              [value]="sourceId()"
              (change)="choose(selector.value)"
            >
              <option value="">{{ 'rooms.permissions.local' | transloco }}</option>
              @for (item of status.sources; track sourceKey(item)) {
                <option [value]="sourceKey(item)">{{ item.label }}</option>
              }
              @for (server of status.servers; track server) {
                <option [value]="'server:' + server">MCP · {{ server }}</option>
              }
            </select>
          </label>
          <label for="room-read-operation"
            >{{ 'rooms.permissions.operation' | transloco }}
            <input
              #tool
              id="room-read-operation"
              data-testid="room-read-name"
              autocomplete="off"
              spellcheck="false"
              [placeholder]="'rooms.permissions.placeholder' | transloco"
              [disabled]="panel.busy()"
              [maxLength]="source() ? 160 : 128"
              [value]="name()"
              (input)="enter(tool.value)"
            />
          </label>
        </div>
        @if (liveLabel(); as label) {
          <small class="live" data-testid="room-operation-label">{{ label }}</small>
        }
        @if (existing(); as saved) {
          <p class="hint" role="status" data-testid="room-duplicate">
            {{ (saved.blocked ? 'rooms.permissions.alreadyBlocked' : 'rooms.permissions.alreadyAllowed') | transloco }}
          </p>
        }
        @if (store.preview(); as preview) {
          <section #card tabindex="-1" aria-live="polite" class="review" data-testid="room-operation-preview">
            @if (preview.group === source()?.group) {
              <small class="review-source">{{ source()?.label }}</small>
              <h3 class="review-title">{{ previewLabel() }}</h3>
              @if (previewLabel() !== preview.operation) {
                <code class="review-id">{{ preview.operation }}</code>
              }
              <h3>{{ 'rooms.permissions.scopeTitle' | transloco }}</h3>
              <p>{{ 'rooms.permissions.scope' | transloco }}</p>
              <p class="warning">{{ 'rooms.permissions.trust' | transloco }}</p>
              <details>
                <summary>{{ 'rooms.permissions.serverDetails' | transloco }}</summary>
                <code>{{ preview.operation }}</code>
                @if (preview.description) {
                  <p>{{ preview.description }}</p>
                }
                @if (preview.fields.length) {
                  <small>{{ 'rooms.permissions.fields' | transloco }}</small>
                  <code>{{ preview.fields.join(', ') }}</code>
                }
              </details>
            } @else {
              <code class="name">{{ preview.operation }}</code>
              <p role="alert">{{ 'rooms.permissions.wrongApp' | transloco }}</p>
            }
          </section>
        }
        @if (rules().length) {
          <h3>{{ 'rooms.permissions.approved' | transloco }} · {{ rules().length }}</h3>
        }
        <div class="rules">
          @for (rule of rules(); track key(rule.read)) {
            @let read = rule.read;
            <div
              class="entry"
              [class.match]="rule === existing()"
              [attr.data-testid]="rule.blocked ? 'room-blocked' : 'room-approved-read'"
            >
              <div>
                <strong class="action-name">{{ rule.label }}</strong>
                <div class="rule-meta">
                  <span>
                    <span [class.text-error]="rule.blocked">{{
                      (rule.blocked ? 'rooms.permissions.blocked' : 'rooms.permissions.allowed') | transloco
                    }}</span>
                    <small> · {{ read.server ?? ('rooms.permissions.local' | transloco) }}</small>
                  </span>
                  @if (rule.label !== (read.operation ?? read.tool)) {
                    <code>{{ read.operation ?? read.tool }}</code>
                  }
                </div>
              </div>
              <button
                type="button"
                class="btn btn-link btn-sm"
                [disabled]="panel.busy()"
                (click)="store.change(read, rule.blocked ? 'unblock' : 'revoke')"
              >
                {{ (rule.blocked ? 'rooms.permissions.unblock' : 'rooms.permissions.revoke') | transloco }}
              </button>
            </div>
          }
        </div>
        @if (!store.preview()) {
          <p class="hint">{{ 'rooms.permissions.unsaved' | transloco }}</p>
        }
      } @else if (!panel.error()) {
        <p role="status">{{ 'rooms.assistant.loading' | transloco }}</p>
      }
      <div roomDialogActions class="actions">
        @if (panel.status() && name().trim() && !existing()) {
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            data-testid="room-block"
            [disabled]="panel.busy() || !candidate()"
            (click)="block()"
          >
            {{ 'rooms.permissions.block' | transloco }}
          </button>
          @if (source() && !store.preview()) {
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-testid="room-read-review"
              [disabled]="panel.busy() || !candidate()"
              (click)="review()"
            >
              {{ 'rooms.permissions.review' | transloco }}
            </button>
          } @else {
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-testid="room-read-approve"
              [disabled]="panel.busy() || !candidate() || (!!source() && store.preview()?.group !== source()?.group)"
              (click)="approve()"
            >
              {{ 'rooms.permissions.approve' | transloco }}
            </button>
          }
        }
      </div>
    </pk-room-dialog>
  `,
  styles: `
    .editor {
      display: grid;
      grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
      gap: 12px;
    }
    label {
      display: grid;
      gap: 6px;
      min-width: 0;
      font-size: 12px;
    }
    input,
    select {
      min-width: 0;
      width: 100%;
      padding: 8px;
      border: 1px solid var(--color-base-300);
      border-radius: 6px;
      background: var(--color-base-100);
    }
    .review {
      overflow-wrap: anywhere;
      scroll-margin-block: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border-radius: 8px;
      background: var(--color-base-200);
      font-size: 13px;
      line-height: 1.45;
      outline: none;
    }
    .review:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
    .review-source {
      display: none;
    }
    /* The source selector can scroll out of view when the review receives focus. */
    @media (max-width: 767px) and (max-height: 680px) {
      .review-source {
        display: block;
      }
    }
    .review .name,
    .review .review-title {
      font-size: 14px;
      font-weight: 600;
    }
    .review .review-id,
    .entry code {
      color: var(--pk-muted);
    }
    .review .review-id {
      margin-top: -4px;
    }
    .live {
      display: block;
      margin-top: -4px;
      overflow-wrap: anywhere;
    }
    .action-name {
      overflow-wrap: anywhere;
      display: block;
      font-size: 14px;
      font-weight: 600;
    }
    .review p {
      margin: 0;
    }
    .warning {
      padding: 8px 12px;
      border-inline-start: 3px solid var(--color-warning);
      border-radius: 6px;
      background: color-mix(in srgb, var(--color-warning) 10%, transparent);
    }
    summary {
      display: list-item;
      padding-block: 6px;
      font-weight: 500;
      cursor: pointer;
    }
    details small {
      display: block;
    }
    .review details p,
    details code,
    details small {
      margin-top: 8px;
    }
    .actions {
      min-width: 0;
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 8px;
      margin-inline-start: auto;
    }
    .actions button {
      height: auto;
      min-height: 36px;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    h3 {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
    }
    .rules:empty {
      display: none;
    }
    .entry {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      border-top: 1px solid var(--color-base-300);
      padding: 10px 0;
    }
    .entry > div {
      flex: 1;
      min-width: 0;
    }
    .rule-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      column-gap: 10px;
      overflow-wrap: anywhere;
      font-size: 12px;
    }
    .rule-meta > span > span {
      font-weight: 500;
    }
    .entry button {
      color: inherit;
      font-weight: 400;
      flex: none;
      padding-inline: 0;
    }
    .match {
      margin: 0 -8px;
      padding-inline: 8px;
      border-radius: 6px;
      background: var(--pk-tint);
    }
    .hint {
      margin: 0;
    }
    small {
      color: var(--pk-muted);
      font-size: 12px;
    }
    code {
      display: block;
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    @media (max-width: 767px) {
      .editor {
        grid-template-columns: minmax(0, 1fr);
      }
      /* The dialog footer is a two-column grid here: Close and Block share a row, the primary action takes a full row below. */
      .actions {
        display: contents;
      }
      .actions .btn-primary {
        grid-column: 1 / -1;
      }
      input,
      select,
      summary,
      .actions button,
      .entry button {
        min-height: 44px;
      }
    }
  `,
})
export class RoomPermissionsDialog {
  readonly closed = output<void>();
  protected readonly store = inject(RoomPermissionsStore);
  protected readonly panel = this.store.panel;
  protected readonly sourceId = signal('');
  protected readonly name = signal('');
  private readonly injector = inject(Injector);
  private readonly card = viewChild<ElementRef<HTMLElement>>('card');
  protected sourceKey(item: RoomOperationSource): string {
    return [item.server, item.tool, item.group].join('/');
  }
  protected readonly source = computed(() =>
    this.panel.status()?.sources.find((item) => this.sourceKey(item) === this.sourceId()),
  );
  /** Saved rules with their display label. The label is presentation only; identity stays in `read`. */
  protected readonly rules = computed(() => {
    const status = this.panel.status();
    const rule = (read: RoomOperation, blocked: boolean) => {
      const groups = read.operation
        ? status?.sources
            .filter((item) => item.server === read.server && item.tool === read.tool)
            .map((item) => item.group)
        : undefined;
      const label = roomActionLabel(read.operation ?? read.tool, groups, status?.titles?.[roomOperationKey(read)]);
      return { read, blocked, label };
    };
    return [
      ...(status?.reads ?? []).map((read) => rule(read, false)),
      ...(status?.blocked ?? []).map((read) => rule(read, true)),
    ];
  });
  /** Readable heading for the review card; the group is verified against the selected source by the template. */
  protected readonly previewLabel = computed(() => {
    const preview = this.store.preview();
    return preview && roomActionLabel(preview.operation, preview.group, preview.title);
  });
  private readonly parsed = computed<RoomOperation | undefined>(() => {
    const name = this.name().trim();
    if (!this.panel.status() || !name) return;
    const source = this.source();
    if (!source && this.sourceId() && !this.sourceId().startsWith('server:')) return;
    return RoomOperationSchema.safeParse(
      source
        ? { server: source.server, tool: source.tool, operation: name }
        : { server: this.sourceId().slice(7) || null, tool: name },
    ).data;
  });
  /** The saved rule the typed operation already matches, if any. */
  protected readonly existing = computed(() => {
    const read = this.parsed();
    return read && this.rules().find((saved) => this.key(saved.read) === this.key(read));
  });
  protected readonly candidate = computed(() => (this.existing() ? undefined : this.parsed()));
  /** Direct MCP and local tools skip the review card, so the readable name shows beside the field while typing. */
  protected readonly liveLabel = computed(() => {
    const read = this.candidate();
    if (!read || this.source()) return;
    const label = roomActionLabel(read.tool);
    return label === read.tool ? undefined : label;
  });
  protected readonly key = roomOperationKey;
  protected choose(source: string): void {
    this.sourceId.set(source);
    this.enter('');
  }
  protected enter(value: string): void {
    this.name.set(value);
    this.panel.error.set(undefined);
    this.store.preview.set(undefined);
  }
  protected async review(): Promise<void> {
    const read = this.candidate();
    if (!read?.operation) return;
    if (!(await this.store.review(read))) return;
    afterNextRender(
      () => {
        const review = this.card()?.nativeElement;
        review?.focus();
        review?.scrollIntoView?.({ block: 'nearest' });
      },
      { injector: this.injector },
    );
  }
  protected async block(): Promise<void> {
    const read = this.candidate();
    if (read && (await this.store.change(read, 'block'))) this.enter('');
  }
  protected async approve(): Promise<void> {
    const read = this.candidate();
    const review = this.store.preview();
    if (!read || (read.operation && (review?.operation !== read.operation || review.group !== this.source()?.group)))
      return;
    if (await this.store.change(read, 'allow', review?.revision)) this.enter('');
    else this.store.preview.set(undefined);
  }
}
