import type { Meta, StoryObj } from '@storybook/angular-vite';
import { moduleMetadata } from '@storybook/angular-vite';
import { PkShimmer } from '../src';

const meta = {
  title: 'Conversation/Shimmer',
  component: PkShimmer,
  decorators: [moduleMetadata({ imports: [PkShimmer] })],
  argTypes: {
    rows: { control: { type: 'number', min: 1, max: 8, step: 1 } },
    title: { control: 'boolean' },
    label: { control: 'text' },
  },
  args: { rows: 3, title: false, label: '' },
  render: (args) => ({
    props: args,
    template: `<pk-shimmer [rows]="rows" [title]="title" [label]="label" />`,
  }),
} satisfies Meta<PkShimmer>;

export default meta;
type Story = StoryObj<PkShimmer>;

export const Default: Story = {};

export const WithTitle: Story = { args: { rows: 4, title: true } };

export const SingleBar: Story = { args: { rows: 1 } };

export const NamedRegion: Story = { args: { rows: 5, label: 'Loading thread history' } };

export const ReplacedByContent: Story = {
  args: { rows: 4, title: true, label: 'Loading thread' },
  render: (args) => ({
    props: { ...args, loaded: false },
    template: `
      <button type="button" class="btn btn-sm mb-4" (click)="loaded = !loaded">
        {{ loaded ? 'Show the loading state' : 'Finish loading' }}
      </button>
      @if (loaded) {
        <div class="prose">
          <h2>Fix Linux workspace installation</h2>
          <p>Started yesterday in the Cloud room. 14 turns, last active 20 minutes ago.</p>
          <p>The checkout now runs before the install and the nightly job is green again.</p>
        </div>
      } @else {
        <pk-shimmer [rows]="rows" [title]="title" [label]="label" />
      }`,
  }),
};
