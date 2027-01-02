import { DialogStore } from '@pi-kit/data-access';
import { Component, inject } from '@angular/core';
import { PkSegmented } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { ChangesStore } from '@pi-kit/review/data';
import { branchSource, type ChangeSource } from '@pi-kit/protocol';

/** Review navigation stays visible while the code scrolls; full paths remain available in the file picker. */
@Component({
  selector: 'pk-review-toolbar',
  imports: [PkSegmented, TranslocoPipe],
  host: { class: 'pk-review-toolbar' },
  template: `
    <select
      class="select select-sm pk-review-source"
      [attr.aria-label]="'review.changesPanel.source' | transloco"
      [value]="review.source()"
      (change)="source($event)"
    >
      <option value="thread">{{ 'review.changesPanel.thisThread' | transloco }}</option>
      <option value="worktree">{{ 'review.changesPanel.workingTree' | transloco }}</option>
      <option value="last">{{ 'review.changesPanel.lastTurn' | transloco }}</option>
      <option value="base">{{ 'review.changesPanel.commitsSinceBranch' | transloco }}</option>
      <option value="combined">{{ 'review.changesPanel.allChangesSinceBranch' | transloco }}</option>
      <option value="outcome" [disabled]="!review.hasOutcome()">{{ 'review.changesPanel.outcome' | transloco }}</option>
    </select>
    <div class="pk-review-navigation">
      <select
        class="select select-sm pk-review-file"
        [attr.aria-label]="'shell.app.changedFiles' | transloco"
        [title]="review.selectedId() ?? ''"
        [disabled]="!review.files().length"
        (change)="select($event)"
      >
        @if (!review.selectedId()) {
          <option value="">{{ 'shell.app.changedFiles' | transloco }}</option>
        }
        @for (file of review.files(); track file.path; let i = $index) {
          <option [value]="file.path" [selected]="file.path === review.selectedId()">
            {{ i + 1 }}. {{ file.path }}
          </option>
        }
      </select>
      <button
        type="button"
        class="btn btn-ghost btn-sm btn-square"
        [attr.aria-label]="'review.toolbar.previousFile' | transloco"
        [title]="'review.toolbar.previousFile' | transloco"
        [disabled]="review.selectedIndex() <= 0"
        (click)="move(-1)"
      >
        ‹
      </button>
      <button
        type="button"
        class="btn btn-ghost btn-sm btn-square"
        [attr.aria-label]="'review.toolbar.nextFile' | transloco"
        [title]="'review.toolbar.nextFile' | transloco"
        [disabled]="review.selectedIndex() < 0 || review.selectedIndex() >= review.files().length - 1"
        (click)="move(1)"
      >
        ›
      </button>
    </div>
    <span class="pk-review-progress muted t-xs" [title]="review.summary()">
      {{ 'shell.app.ofViewed' | transloco: { value1: review.viewedCount(), value2: review.files().length } }}
    </span>
    <pk-segmented
      class="pk-review-layout"
      size="xs"
      toggle
      [label]="'shell.app.diffLayout' | transloco"
      [options]="[
        { value: 'unified', label: 'shell.app.unified' | transloco },
        { value: 'split', label: 'shell.app.split' | transloco },
      ]"
      [value]="review.layout()"
      (valueChange)="$event === 'split' || $event === 'unified' ? review.setLayout($event) : null"
    />
  `,
})
export class ReviewToolbar {
  protected readonly review = inject(ChangesStore);

  private readonly dialogs = inject(DialogStore);
  protected async source(event: Event): Promise<void> {
    const id = this.review.threadId();
    const select = event.target as HTMLSelectElement;
    const source = select.value as ChangeSource;
    const branch = branchSource(source)
      ? (await this.dialogs.askName(this.review.baseBranch(), 'Compare with local branch', 'Branch'))?.trim()
      : undefined;
    if (id === this.review.threadId()) this.review.setSource(source, branch);
    select.value = this.review.source();
  }

  protected select(event: Event): void {
    this.review.select((event.target as HTMLSelectElement).value);
  }

  protected move(offset: number): void {
    const file = this.review.files()[this.review.selectedIndex() + offset];
    if (file) this.review.select(file.path);
  }
}
