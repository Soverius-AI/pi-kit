import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkIcon } from '../src';

export default { title: 'Navigation/Context inspector', tags: ['full-page'] } satisfies Meta;

export const ByKind: StoryObj = {
  render: () => ({
    moduleMetadata: { imports: [PkIcon] },
    props: {
      expanded: 'Tool output',
      groups: [
        {
          label: 'Tool output',
          tokens: 6000,
          source: 'pnpm test',
          preview: '✓ Project switcher\n✓ Keyboard navigation\n✓ Focus restoration',
        },
        {
          label: 'Messages',
          tokens: 3000,
          source: 'Turn 12',
          preview: 'Review the keyboard shortcuts in the project switcher.',
        },
        {
          label: 'Instructions',
          tokens: 1000,
          source: 'AGENTS.md',
          preview: 'Run the affected tests before finishing.',
        },
      ],
    },
    template: `
      <section class="pk-context max-w-sm">
        <div class="head"><b>10k of 32k tokens</b>
          <progress class="progress progress-primary w-full" aria-label="Context used" value="10000" max="32000"></progress>
          <span class="t-xs muted">Token counts are estimates.</span>
        </div>
        <div class="groups" role="list" aria-label="Context by kind">
          @for(group of groups;track group.label) {
            <div class="group" role="listitem">
              <button type="button" class="row" [attr.aria-expanded]="expanded === group.label"
                (click)="expanded = expanded === group.label ? '' : group.label">
                <pk-icon class="chev" size="14" [name]="expanded === group.label ? 'chevron-down' : 'chevron-right'" />
                <span class="lbl">{{group.label}}</span>
                <span class="share"><span class="fill" [style.width.%]="group.tokens/100"></span></span>
                <span class="num">{{group.tokens/1000}}k</span>
              </button>
              @if(expanded === group.label) {
                <details class="item"><summary><span class="lbl truncate">{{group.source}}</span><span class="num">{{group.tokens/1000}}k</span></summary>
                  <pre class="text">{{group.preview}}</pre><p class="t-xs muted px-2">Preview truncated</p>
                </details>
              }
            </div>
          }
        </div>
      </section>`,
  }),
};
