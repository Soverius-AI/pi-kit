import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkLogo } from '../src';

export default {
  title: 'Identity/Logo',
  component: PkLogo,
  argTypes: {
    tone: { control: 'radio', options: ['mono', 'gold'] },
    size: { control: { type: 'range', min: 16, max: 120, step: 2 } },
    wordmark: { control: 'boolean' },
  },
  args: { tone: 'gold', size: 56, wordmark: true },
  render: (args) => ({
    props: args,
    template: `<pk-logo class="text-primary" [tone]="tone" [size]="size" [wordmark]="wordmark" />`,
  }),
} satisfies Meta<PkLogo>;
export const Wordmark: StoryObj<PkLogo> = {};
export const Chrome: StoryObj<PkLogo> = { args: { tone: 'mono', wordmark: false, size: 24 } };
