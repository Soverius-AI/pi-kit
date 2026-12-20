import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkChangesPill, PkDiffTotals, PkOutcomeBadge, PkProtectionBadge, type PkOutcomeKind } from '../src';

export default { title: 'Review/Badges' } satisfies Meta;

export const Changes: StoryObj<PkChangesPill> = {
  args: { added: 24, removed: 6 },
  argTypes: { added: { control: { type: 'number', min: 0 } }, removed: { control: { type: 'number', min: 0 } } },
  render: (args) => ({
    moduleMetadata: { imports: [PkChangesPill, PkDiffTotals] },
    props: { ...args, open: false },
    template: `
      <pk-changes-pill [added]="added" [removed]="removed" title="Toggle file changes" (pressed)="open = !open" />
      @if(open){
        <div class="flex items-center gap-3 mt-4"><code>src/index.ts</code><pk-diff-totals [added]="added" [removed]="removed"/></div>
      }`,
  }),
};

export const Outcomes: StoryObj = {
  render: () => ({
    moduleMetadata: { imports: [PkOutcomeBadge] },
    props: {
      description: '',
      outcomes: [
        { kind: 'committed', title: 'Committed as 81af4e2' },
        { kind: 'pr', title: 'Opened pull request #42' },
        { kind: 'merged', title: 'Merged into main' },
      ] satisfies { kind: PkOutcomeKind; title: string }[],
    },
    template: `
      <div class="flex gap-4 items-center flex-wrap">
        @for(item of outcomes;track item.kind) {
          <pk-outcome-badge [kind]="item.kind" [opensMenu]="false" [title]="item.title" (pressed)="description = item.title" />
        }
        <output>{{description || 'Select an outcome'}}</output>
      </div>`,
  }),
};

export const Protection: StoryObj<PkProtectionBadge> = {
  args: { mode: 'sandboxed', active: true, attention: false, busy: false },
  argTypes: {
    mode: { control: 'radio', options: ['sandboxed', 'bypass'] },
    active: { control: 'boolean' },
    attention: { control: 'boolean' },
    busy: { control: 'boolean' },
  },
  render: (args) => ({
    moduleMetadata: { imports: [PkProtectionBadge] },
    props: args,
    template: `<div class="flex gap-3 items-center">
      <pk-protection-badge [mode]="mode" [active]="active" [attention]="attention" [busy]="busy" />
      {{busy ? 'Applying settings…' : mode === 'sandboxed' ? 'Sandboxed' : 'Bypass'}}
    </div>`,
  }),
};

export const ProtectionStates: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkProtectionBadge] },
    template: `
      <ul class="grid gap-4 text-sm">
        <li class="flex items-center gap-3"><pk-protection-badge mode="sandboxed" [active]="true" />Sandbox active</li>
        <li class="flex items-center gap-3"><pk-protection-badge mode="sandboxed" />Sandbox inactive</li>
        <li class="flex items-center gap-3"><pk-protection-badge mode="bypass" [attention]="true" label="Warning" />Bypass enabled</li>
        <li class="flex items-center gap-3"><pk-protection-badge mode="sandboxed" [busy]="true" />Applying changes…</li>
      </ul>`,
  }),
};

export const DiffTotals: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkDiffTotals] },
    template: `
      <div class="grid grid-cols-[1fr_auto] items-center gap-3 max-w-sm mono text-sm">
        <span>README.md</span><pk-diff-totals [added]="0" [removed]="0" />
        <span>src/index.ts</span><pk-diff-totals [added]="18" [removed]="0" />
        <span>src/legacy.ts</span><pk-diff-totals [added]="0" [removed]="102" />
        <span>src/navigation.ts</span><pk-diff-totals [added]="23" [removed]="11" />
      </div>`,
  }),
};
