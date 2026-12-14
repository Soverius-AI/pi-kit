import { Component, computed, inject, signal } from '@angular/core';
import { ThreadEngines, UiStore } from '@pi-kit/data-access';
import { PkIcon } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type { AcpTask } from '@pi-kit/protocol';
import { AcpActivityStore, ThreadsStore } from '@pi-kit/threads/api';

@Component({
  selector: 'pk-acp-agents-panel',
  imports: [PkIcon, TranslocoPipe],
  host: { class: 'pk-panel', '[attr.aria-label]': "i18n.t('agents.agentsPanel.agents')" },
  templateUrl: './acp-agents-panel.html',
  styleUrl: './acp-agents-panel.css',
})
export class AcpAgentsPanel {
  protected readonly i18n = inject(Language);
  protected readonly store = inject(AcpActivityStore);
  protected readonly ui = inject(UiStore);
  private readonly threads = inject(ThreadsStore);
  private readonly engines = inject(ThreadEngines);
  protected readonly name = computed(() => this.engines.name(this.threads.selected()?.harness));
  protected readonly selected = signal<string | undefined>(undefined);
  protected readonly opened = computed(() => {
    const list = this.store.tasks();
    return list.find((item) => item.id === this.selected()) ?? list.find((item) => item.permissions.length) ?? list[0];
  });
  protected readonly entries = computed(() => {
    const entries = this.opened()?.entries ?? [];
    // Codex can echo the child's final message as the report sent to its parent.
    return entries.filter((entry, index) => {
      const next = entries[index + 1];
      return !(entry.kind === 'text' && next?.kind === 'reply' && entry.text === next.text);
    });
  });
  protected state(child: AcpTask) {
    return child.permissions.length ? 'waiting' : child.state;
  }
  protected summary(child: AcpTask) {
    const last = child.entries.at(-1);
    return last?.text || child.description || this.i18n.t('agents.acp.' + this.state(child));
  }
}
