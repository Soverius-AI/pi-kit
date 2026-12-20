import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkSegmented } from '../src';

export default {
  title: 'Controls/Segmented',
  component: PkSegmented,
  args: {
    label: 'Workspace view',
    options: [
      { value: 'files', label: 'Files', icon: 'files' },
      { value: 'changes', label: 'Changes', icon: 'changes', attention: true },
      { value: 'terminal', label: 'Terminal', icon: 'terminal' },
      { value: 'browser', label: 'Browser', icon: 'browser', disabled: true, disabledTip: 'Only available on desktop' },
    ],
    size: 'md',
    value: 'files',
    fill: false,
    iconsOnly: false,
    toggle: false,
    clearable: false,
  },
  parameters: { controls: { exclude: ['labelledBy', 'valueChange'] } },
  argTypes: {
    size: { control: 'inline-radio', options: ['xs', 'sm', 'md'] },
    value: { control: 'select', options: ['files', 'changes', 'terminal'] },
  },
} satisfies Meta<PkSegmented>;

type Story = StoryObj<PkSegmented>;
export const Workspace: Story = {};
export const Toolbar: Story = { args: { size: 'sm', iconsOnly: true, toggle: true, clearable: true } };
export const Responsive: Story = { args: { fill: true } };

/** Constrain the host to exercise the measured layout with no icons to fall back to. */
export const TextOnly: Story = {
  args: {
    size: 'xs',
    fill: true,
    options: [
      { value: 'files', label: 'Project files' },
      { value: 'changes', label: 'Changes', attention: true },
      { value: 'terminal', label: 'Terminal' },
    ],
  },
  parameters: { controls: { include: ['options', 'value', 'size'] } },
  render: (args) => ({
    props: { ...args, widths: [216, 136] },
    template: `
      <div class="grid gap-6">
        @for(width of widths; track width) {
          <section [style.width.px]="width">
            <h3 class="t-xs muted mb-2" [id]="'fit-' + width">{{width === 216 ? 'Tight' : 'Scrollable'}} · {{width}} px</h3>
            <pk-segmented [labelledBy]="'fit-' + width" [options]="options" [size]="size" [fill]="fill" [(value)]="value"/>
          </section>
        }
      </div>`,
  }),
};
