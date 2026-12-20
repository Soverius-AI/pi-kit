import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkSlider } from '../src';

export default {
  title: 'Controls/Slider',
  component: PkSlider,
  args: { label: 'Interface scale', min: 75, max: 150, step: 5, value: 100, disabled: false },
  argTypes: {
    value: { control: { type: 'range', min: 75, max: 150, step: 5 } },
    disabled: { control: 'boolean' },
  },
  render: (args) => ({
    props: args,
    template: `
      <div class="flex items-center gap-4 max-w-md">
        <span>{{label}}</span>
        <pk-slider [label]="label" [min]="min" [max]="max" [step]="step" [(value)]="value" [disabled]="disabled" />
        <output class="mono">{{value}}%</output>
      </div>`,
  }),
} satisfies Meta<PkSlider>;

export const Scale: StoryObj<PkSlider> = {};
export const Disabled: StoryObj<PkSlider> = { args: { disabled: true, value: 125 } };
