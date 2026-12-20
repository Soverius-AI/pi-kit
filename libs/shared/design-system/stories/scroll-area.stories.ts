import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkScrollArea, PkScrollToLatest } from '../src';

export default {
  title: 'Navigation/Scroll area',
  component: PkScrollArea,
  args: { maxHeight: '200px' },
  argTypes: { maxHeight: { control: 'text' } },
  render: (args) => ({
    moduleMetadata: { imports: [PkScrollToLatest] },
    props: { ...args, entries: Array.from({ length: 32 }, (_, i) => 'Compiled module ' + (i + 1)) },
    template: `
      <pk-scroll-area label="Build output" [maxHeight]="maxHeight">
        @for(entry of entries; track entry){ <div class="mono muted">{{entry}}</div> }
        <p #last class="text-success">Build complete</p>
      </pk-scroll-area>
      <div class="mt-4"><pk-scroll-to-latest text="Jump to latest" label="Jump to latest output"
        (pressed)="last.scrollIntoView({block:'nearest'})" /></div>`,
  }),
} satisfies Meta<PkScrollArea>;

export const BuildOutput: StoryObj<PkScrollArea> = {};
