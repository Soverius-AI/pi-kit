import type { Meta, StoryObj } from '@storybook/angular-vite';
import { moduleMetadata } from '@storybook/angular-vite';
import { PkAnsiText } from '../src';

const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

const meta = {
  title: 'Conversation/ANSI Text',
  component: PkAnsiText,
  decorators: [moduleMetadata({ imports: [PkAnsiText] })],
  argTypes: { text: { control: 'text' } },
  args: {
    text: '\u001b[32m●\u001b[0m main \u001b[2m·\u001b[0m \u001b[33m3 changed\u001b[0m \u001b[2m· pi-kit · 41% context\u001b[0m',
  },
  render: (args) => ({
    props: args,
    template: `<div class="font-mono text-xs leading-5 whitespace-pre-wrap"><pk-ansi-text [text]="text" /></div>`,
  }),
} satisfies Meta<PkAnsiText>;

export default meta;
type Story = StoryObj<PkAnsiText>;

export const StatusEntry: Story = {};

export const Styles: Story = {
  args: {
    text: '\u001b[1mbold\u001b[22m  \u001b[2mdim\u001b[22m  \u001b[3mitalic\u001b[23m  \u001b[4munderline\u001b[24m  \u001b[1m\u001b[4m\u001b[31mbold red underline\u001b[0m  plain',
  },
};

export const SixteenColours: Story = {
  args: {
    text: names
      .map((name, i) => `\u001b[${30 + i}m${name.padEnd(10)}\u001b[0m\u001b[${90 + i}mbright ${name}\u001b[0m`)
      .join('\n'),
  },
};

export const ExtendedColours: Story = {
  args: {
    text: '\u001b[38;5;208mindexed 208\u001b[0m  \u001b[38;2;120;200;255mrgb 120 200 255\u001b[0m  \u001b[48;5;236m\u001b[38;5;255m white on grey 236 \u001b[0m',
  },
};

export const ControlsDiscarded: Story = {
  args: {
    text: '\u001b]0;pi-kit build\u0007\u001b[2K\u001b[1GBuilding backend\u001b[?25l \u001b[32mdone\u001b[0m in 4.1s\u0007',
  },
};
