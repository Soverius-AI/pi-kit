import { CdkMenu, CdkMenuItemRadio, CdkMenuTrigger } from '@angular/cdk/menu';
import { type ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import { EngineLogo } from '@pi-kit/ui';
import { ChatStore } from '@pi-kit/chat/data';
import { EffortControl, effortPositions } from './effort-control';
import { PkIcon, PkSafeOverlay, PkSelectTrigger, PkTip } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';

const order = ['model', 'thought_level', 'mode'];

@Component({
  selector: 'pk-acp-controls',
  imports: [
    EngineLogo,
    CdkMenu,
    CdkMenuTrigger,
    CdkMenuItemRadio,
    PkSafeOverlay,
    PkIcon,
    PkSelectTrigger,
    PkTip,
    EffortControl,
    TranslocoPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './acp-controls.html',
  styleUrl: './acp-controls.css',
})
export class AcpControls {
  protected readonly chat = inject(ChatStore);
  protected readonly disabled = computed(() => this.chat.running() || this.chat.waitingForAnswer());
  protected readonly positions: ConnectedPosition[] = effortPositions('composer', 'start');
  protected readonly controls = computed(() => {
    return this.chat
      .agentOptions()
      .filter((o) => o.choices.length > 1)
      .map((option) => {
        const category = option.category ?? option.id;
        const labels = new Map(option.choices.map((c) => [c.id, c.name]));
        const selected = option.current;
        return {
          ...option,
          category,
          labels,
          selected,
          label: labels.get(selected) ?? selected,
          levels: [...labels.keys()],
        };
      })
      .sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
  });
  private readonly context = computed(() =>
    JSON.stringify([
      this.chat.threadId(),
      this.chat.localAgentThread()?.harness,
      this.disabled(),
      this.controls().map((c) => [c.id, c.levels]),
    ]),
  );
  protected readonly open = linkedSignal({ source: this.context, computation: (): string | undefined => undefined });
  protected readonly preview = linkedSignal({ source: this.open, computation: (): string | undefined => undefined });

  protected pick(optionId: string, id: string) {
    if (!this.disabled() && this.controls().some((option) => option.id === optionId && option.labels.has(id)))
      this.chat.selectHarnessOption(optionId, id);
  }
}
