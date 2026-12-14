import { Component, computed, inject, input, output, signal } from '@angular/core';
import { engineKey, ThreadEngines, UiStore } from '@pi-kit/data-access';
import { PkIcon, PkTip, PkViewportMenu } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { type ThreadHarness, type ThreadSummary } from '@pi-kit/protocol';
import { EngineLogo } from '@pi-kit/ui';
import { ThreadsStore } from '@pi-kit/threads/data';

@Component({
  selector: 'pk-thread-engine-menu',
  imports: [EngineLogo, PkIcon, PkTip, PkViewportMenu, TranslocoPipe],
  templateUrl: './thread-engine-menu.html',
})
export class ThreadEngineMenu {
  readonly compact = input(false);
  readonly thread = input<ThreadSummary>();
  readonly opened = output<string>();
  protected readonly engines = inject(ThreadEngines);
  protected readonly bus = inject(UiStore);
  private readonly store = inject(ThreadsStore);
  private readonly saving = signal(false);
  protected readonly current = computed(() => (this.thread() ? engineKey(this.thread()?.harness) : undefined));
  protected readonly name = computed(() => this.engines.name(this.thread()?.harness));
  protected readonly prefix = computed(() => (this.thread() ? 'switch-' : this.compact() ? 'new-' : 'welcome-'));
  protected readonly disabled = computed(() => {
    const thread = this.thread();
    return this.saving() || (thread ? thread.running || thread.waiting : !this.store.workspace());
  });

  protected async choose(harness: ThreadHarness): Promise<void> {
    if (!this.engines.local || this.disabled() || engineKey(harness) === this.current()) return;
    this.saving.set(true);
    try {
      const current = this.thread();
      if (current) {
        await this.store.changeEngine(current.id, harness).catch(() => undefined);
      } else {
        const thread = await this.store.create(undefined, undefined, undefined, harness).catch(() => undefined);
        if (thread) this.opened.emit(thread.id);
      }
    } finally {
      this.saving.set(false);
    }
  }
}
