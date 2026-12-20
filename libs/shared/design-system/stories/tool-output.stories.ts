import type { Meta, StoryObj } from '@storybook/angular-vite';
import { useEffect } from 'storybook/preview-api';
import { moduleMetadata } from '@storybook/angular-vite';
import { PkToolOutput } from '../src';

const passing = [
  '\u001b[2m$ pnpm nx test backend\u001b[0m',
  ' \u001b[32m✓\u001b[0m src/cloud-host/cloud-run-policy.spec.ts \u001b[2m(14 tests) 38ms\u001b[0m',
  ' \u001b[32m✓\u001b[0m src/pi/read-only-tools.spec.ts \u001b[2m(28 tests) 52ms\u001b[0m',
  ' \u001b[32m✓\u001b[0m src/pi/ui-bridge.spec.ts \u001b[2m(9 tests) 21ms\u001b[0m',
  '',
  ' \u001b[2mTest Files\u001b[0m  \u001b[1m\u001b[32m3 passed\u001b[0m (3)',
  ' \u001b[2m     Tests\u001b[0m  \u001b[1m\u001b[32m51 passed\u001b[0m (51)',
  ' \u001b[2m  Duration\u001b[0m  1.84s',
].join('\n');

const failing = [
  '\u001b[2m$ pnpm nx test backend\u001b[0m',
  ' \u001b[31m✗\u001b[0m src/rooms/room-lead.service.spec.ts \u001b[2m(12 tests | 1 failed) 64ms\u001b[0m',
  '   \u001b[31m✗ reuses the assistant thread when the room already has one\u001b[0m',
  "     \u001b[1mAssertionError\u001b[0m expected 'thread_new' to be 'thread_7f3a'",
  '',
  ' \u001b[2mTest Files\u001b[0m  \u001b[1m\u001b[31m1 failed\u001b[0m (1)',
  ' \u001b[2m     Tests\u001b[0m  \u001b[1m\u001b[31m1 failed\u001b[0m \u001b[2m|\u001b[0m \u001b[32m11 passed\u001b[0m (12)',
].join('\n');

const meta = {
  title: 'Conversation/Tool Output',
  component: PkToolOutput,
  decorators: [moduleMetadata({ imports: [PkToolOutput] })],
  argTypes: {
    text: { control: 'text' },
    note: { control: 'text' },
    live: { control: 'boolean' },
  },
  args: { text: passing, live: false },
  render: (args) => ({
    props: args,
    template: `<pk-tool-output [text]="text" [note]="note" [live]="live" />`,
  }),
} satisfies Meta<PkToolOutput>;

export default meta;
type Story = StoryObj<PkToolOutput>;

export const Passing: Story = {};

export const Failing: Story = { args: { text: failing } };

export const WithNote: Story = { args: { note: 'Showing the last 8 of 1,482 lines' } };

export const Live: Story = {
  args: {
    text: passing.split('\n').slice(0, 3).join('\n') + '\n',
    note: 'Running for 12s',
    live: true,
  },
};

export const Collapsed: Story = {
  args: { text: Array.from({ length: 18 }, (_, i) => '✓ Checked module ' + (i + 1)).join('\n') },
  decorators: [
    (story) => {
      useEffect(() => {
        const root = document.documentElement;
        root.dataset['toolOutput'] = 'collapsed';
        return () => {
          delete root.dataset['toolOutput'];
        };
      }, []);
      return story();
    },
  ],
};
