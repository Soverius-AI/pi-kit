import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PkLogo } from '@pi-kit/design-system';
import { acpProviderRegistry, type ProviderMark, type ThreadHarness } from '@pi-kit/protocol';

const colorMarks = new Set<ProviderMark>([
  'anthropic',
  'cerebras',
  'cohere',
  'deepseek',
  'google',
  'kimi',
  'minimax',
  'microsoft',
  'mistral',
  'openrouter',
  'perplexity',
  'qwen',
]);

export interface ProviderLogo {
  src: string;
  color: boolean;
}

/** The logo of a bundled mark, such as an ACP agent's `icon`. */
export function markLogo(mark: ProviderMark): ProviderLogo {
  return { src: `/provider-logos/${mark}.svg`, color: colorMarks.has(mark) };
}

/** The caller chooses a fallback for an agent with no bundled mark. */
@Component({
  selector: 'pk-engine-logo',
  imports: [PkLogo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (image(); as logo) {
      <img [src]="logo.src" [class.mono]="!logo.color" width="16" height="16" alt="" />
    } @else if (harness()?.kind === 'acp') {
      <ng-content />
    } @else {
      <pk-logo tone="gold" [size]="16" />
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 0;
    }
    img {
      width: 16px;
      height: 16px;
      flex: none;
      object-fit: contain;
    }
    :host-context([data-scheme='dark']) .mono {
      filter: invert(1);
    }
  `,
})
export class EngineLogo {
  readonly harness = input<ThreadHarness>();
  protected readonly image = computed(() => {
    const harness = this.harness();
    const provider = harness?.kind === 'acp' ? acpProviderRegistry.get(harness.agentId) : undefined;
    return provider ? markLogo(provider.icon) : undefined;
  });
}
