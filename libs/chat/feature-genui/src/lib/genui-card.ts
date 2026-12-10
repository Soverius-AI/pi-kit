import { Component, computed, inject, input } from '@angular/core';
import {
  CopilotGenerativeUIActivityRenderer,
  CopilotGenerativeUISurfaceView,
  type CopilotGenerativeUIChatCard,
} from '@copilotkit/angular/generative-ui';
import { ThemeStore } from '@pi-kit/data-access';
import { TranslocoPipe } from '@pi-kit/i18n';
import { PkGenUiFrame, PkTurn } from '@pi-kit/design-system';
import { PkGenUiTurn } from './genui-turn';

type Surface = ReturnType<CopilotGenerativeUIChatCard['surface']>;
type Rejected = ReturnType<CopilotGenerativeUIChatCard['rejected']>;

@Component({
  selector: 'pk-genui-card',
  imports: [CopilotGenerativeUISurfaceView, PkGenUiFrame, PkTurn, PkGenUiTurn, TranslocoPipe],
  host: { class: 'block w-full min-w-0', '[attr.data-generative-ui-chat-surface]': 'surfaceId()' },
  template: `
    <pk-turn role="pi" [pkGenUiTurn]="messageId()">
      <pk-genui-frame
        [title]="'chat.genuiCard.generatedUI' | transloco"
        [label]="'chat.genuiCard.renderedFromA2UI' | transloco"
      >
        @if (!surface().failed) {
          @for (theme of [theme()]; track theme) {
            <div class="p-3">
              <copilot-generative-ui-surface-view [surface]="surface()" />
            </div>
          }
        }
        @for (problem of rejected(); track $index) {
          <p role="alert" class="px-3 pb-3 text-sm text-error">{{ problem.reason }}</p>
        }
      </pk-genui-frame>
    </pk-turn>
  `,
})
export class PkGenUiCard {
  readonly surface = input.required<Surface>();
  readonly surfaceId = input.required<string>();
  readonly isStreaming = input(false);
  readonly error = input<Error | undefined>(undefined);
  readonly rejected = input<Rejected>([]);

  private readonly renderer = inject(CopilotGenerativeUIActivityRenderer, { optional: true });
  protected readonly messageId = computed(() => this.renderer?.message()?.id);
  protected readonly theme = inject(ThemeStore).theme;
}
