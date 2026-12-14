import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { PkNotice } from '@pi-kit/design-system';
import { type CloudMessage, CloudProblem } from '@pi-kit/remote-cloud-http';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudTextPipe } from '@pi-kit/remote-ui';
import { ManagedWorkbench } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-cloud-workbench',
  host: { '[class.fill]': 'fill()' },
  imports: [PkNotice, TranslocoPipe, CloudTextPipe],
  template: `
    @if (mobileOrigin()) {
      @if (problem()) {
        <pk-notice tone="error" [text]="problem() | cloudText" />
      }
      @if (thread()) {
        <button type="button" class="btn btn-primary" [disabled]="opening()" (click)="open()">
          {{ (opening() ? 'cloud.workspace.workbench.opening' : 'cloud.workspace.workbench.open') | transloco }}
        </button>
      }
    } @else {
      <iframe
        class="panel workbench-frame"
        [class.compact]="compact()"
        [src]="source()"
        [title]="'cloud.workspace.workbench.title' | transloco"
      ></iframe>
    }
  `,
  styles: `
    .workbench-frame {
      display: block;
      width: 100%;
      height: max(28rem, calc(100dvh - 13rem));
    }
    :host(.fill) {
      display: block;
      flex: 1;
      min-height: 0;
    }
    :host(.fill) .workbench-frame {
      height: 100%;
    }
    :host-context(.console.focused) .workbench-frame {
      border: 0;
      border-radius: 0;
    }
    .workbench-frame.compact {
      height: max(
        22rem,
        calc(100dvh - var(--pk-mobile-header-height) - var(--pk-mobile-nav-clearance) - var(--pk-safe-top) - 6.5rem)
      );
    }
  `,
})
export class CloudWorkbench {
  readonly host = input.required<string>();
  readonly thread = input.required<string>();
  readonly mobileOrigin = input('');
  readonly reopen = input(0);
  readonly compact = input(false);
  readonly fill = input(false);
  protected readonly problem = signal<CloudMessage | null>(null);
  protected readonly opening = signal(false);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly managed = inject(ManagedWorkbench);
  private readonly language = inject(Language);
  protected readonly source = computed(() => {
    const thread = this.thread();
    const query = '?' + new URLSearchParams({ ...(thread ? { thread } : {}), lang: this.language.code() });
    return this.sanitizer.bypassSecurityTrustResourceUrl('/workbench/' + encodeURIComponent(this.host()) + query);
  });

  constructor() {
    effect(() => {
      const host = this.host();
      const thread = this.thread();
      const origin = this.mobileOrigin();
      this.reopen();
      if (host && thread && origin) untracked(() => void this.openAt(origin, host, thread));
    });
  }

  protected open(): void {
    void this.openAt(this.mobileOrigin(), this.host(), this.thread());
  }

  private async openAt(origin: string, host: string, thread: string): Promise<void> {
    if (this.opening()) return;
    this.opening.set(true);
    this.problem.set(null);
    try {
      await this.managed.open(origin, host, thread);
    } catch (error) {
      this.problem.set(CloudProblem.of(error, 'cloud.workspace.workbench.failed'));
    } finally {
      this.opening.set(false);
    }
  }
}
