import type { Meta, StoryObj } from '@storybook/angular-vite';
import { moduleMetadata } from '@storybook/angular-vite';
import { PK_THINKING_OPEN, PkThink } from '../src';

const meta = {
  title: 'Conversation/Think',
  component: PkThink,
  decorators: [moduleMetadata({ imports: [PkThink] })],
  argTypes: {
    state: { control: 'inline-radio', options: ['streaming', 'done'] },
    label: { control: 'text' },
    live: { control: 'text' },
    meta: { control: 'text' },
  },
  args: { state: 'done', label: 'Thought for 8s', live: '', meta: '1.2k chars' },
  render: (args) => ({
    props: args,
    template: `
      <pk-think [state]="state" [label]="label" [live]="live" [meta]="meta">
        <p>The run is rejected before the session starts, so the policy middleware is the first place to look.</p>
        <p>The middleware reads the room policy from the request, but resumed sessions carry it on the thread instead. That explains why only resumed runs fail.</p>
        <p>I will read the resume spec first, then change the middleware to fall back to the thread policy.</p>
      </pk-think>`,
  }),
} satisfies Meta<PkThink>;

export default meta;
type Story = StoryObj<PkThink>;

export const Done: Story = {};

export const Streaming: Story = {
  args: {
    state: 'streaming',
    label: 'Thinking',
    live: 'Resumed sessions carry the policy on the thread instead.',
    meta: '6s',
  },
};

export const StartsOpen: Story = {
  decorators: [moduleMetadata({ providers: [{ provide: PK_THINKING_OPEN, useValue: () => true }] })],
};
