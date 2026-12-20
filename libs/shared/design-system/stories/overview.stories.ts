import type { Meta, StoryObj } from '@storybook/angular-vite';
import {
  PkActivityRow,
  PkApproval,
  PkAvatar,
  PkDiffTotals,
  PkIcon,
  PkLogo,
  PkRunStatus,
  PkToolOutput,
  PkTurn,
} from '../src';

export default { tags: ['full-page'], title: 'Foundations/Overview' } satisfies Meta;

export const DesignSystem: StoryObj = {
  name: 'Design system',
  render: (_, { globals }) => ({
    moduleMetadata: {
      imports: [PkActivityRow, PkApproval, PkAvatar, PkDiffTotals, PkIcon, PkLogo, PkRunStatus, PkToolOutput, PkTurn],
    },
    props: {
      link: (id: string) =>
        './?path=/story/foundations-' + id + '&globals=theme:' + encodeURIComponent(globals['theme']),
      expanded: false,
      answer: '',
      colors: ['base-100', 'base-300', 'primary', 'info', 'success', 'warning', 'error'],
    },
    template: `
      <header class="flex flex-wrap items-center gap-3 mb-5">
        <pk-logo tone="gold" [wordmark]="true" [size]="38" />
        <h1 class="t-xl muted">Design system</h1>
      </header>
      <p class="prose mb-6">Try a theme in the toolbar, expand the test output, or answer the approval. This example runs locally.</p>
      <section class="rounded-card border border-base-300 overflow-hidden" aria-label="Example thread">
        <header class="flex items-center gap-2 px-4 py-3 bg-base-100 border-b border-base-300">
          <pk-avatar name="Atlas" kind="agent" />
          <strong class="text-sm">Atlas</strong>
          <span class="muted text-sm truncate">Keyboard navigation</span>
          <pk-diff-totals class="ml-auto" [added]="24" [removed]="6" />
        </header>
        <div class="p-4 sm:p-6">
          <pk-turn role="user"><div class="pk-user">Make the project switcher work with the arrow keys.</div></pk-turn>
          <pk-turn>
            <div class="pk-activity">
              <pk-activity-row tool="edit" target="src/project-switcher.ts"><span stat>+18 −6</span></pk-activity-row>
              <pk-activity-row tool="edit" target="src/project-switcher.spec.ts"><span stat>+6</span></pk-activity-row>
              <pk-activity-row tool="bash" target="pnpm test project-switcher" [expandable]="true" [(expanded)]="expanded">
                <span stat>{{expanded ? 'Hide output' : '5 passed'}}</span>
                @if (expanded) { <pk-tool-output text="✓ project-switcher.spec.ts (5 tests)" note="Exit 0 · 1.4s" /> }
              </pk-activity-row>
            </div>
            <p class="prose">The arrow keys now move between projects and skip disabled entries. All five tests pass.</p>
            @if (!answer) {
              <pk-approval question="Commit these changes?" detail="2 files on fix/project-switcher"
                (allow)="answer='Commit approved'" (deny)="answer='Changes left uncommitted'" />
            } @else {
              <div role="status" class="flex items-center gap-2">
                <pk-run-status state="done" [label]="answer" /> {{answer}}
                <button class="btn btn-ghost btn-sm ml-auto" (click)="answer=''">Reset</button>
              </div>
            }
          </pk-turn>
        </div>
      </section>
      <nav class="mt-6 grid gap-2 sm:grid-cols-3 text-sm" aria-label="Explore the library">
        <a class="flex items-center gap-2 hover:underline py-2" [href]="link('colors--palette')" target="_top">
          <span class="flex overflow-hidden rounded-sm border border-base-300">@for (name of colors; track name) {
            <span class="w-2 h-4" [style.background]="'var(--color-' + name + ')'"></span>
          }</span> Colors <pk-icon name="arrow-right" size="14" />
        </a>
        <a class="flex items-center gap-2 hover:underline py-2" [href]="link('typography--scale')" target="_top">
          <span class="t-lg text-primary">Aa</span> Typography <pk-icon name="arrow-right" size="14" />
        </a>
        <a class="flex items-center gap-2 hover:underline py-2" [href]="link('icons--catalog')" target="_top">
          <pk-icon name="sparkle" class="text-primary" /> Icons <pk-icon name="arrow-right" size="14" />
        </a>
      </nav>
    `,
  }),
};
