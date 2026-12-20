import type { Meta, StoryObj } from '@storybook/angular-vite';
import { THINKING_LEVELS } from '@pi-kit/protocol';
import { EffortPanel } from '../src/lib/effort-panel';
import { FlaskIcon } from '../src/lib/flask-icon';

export default {
  title: 'Controls/Effort',
  component: EffortPanel,
  args: { levels: THINKING_LEVELS, level: 'medium', adjustable: true },
  parameters: { controls: { include: ['level', 'adjustable', 'unavailable'] } },
  argTypes: { level: { control: 'select', options: THINKING_LEVELS } },
  render: (args) => ({
    props: { ...args, open: true },
    template: `
      @if(open) {
        <pk-effort-panel [levels]="levels" [level]="level" [adjustable]="adjustable" [unavailable]="unavailable"
          (preview)="level = levels[$event]" (commit)="open = false" (dismiss)="open = false" />
      } @else {<button class="btn btn-sm" (click)="open = true">Effort · {{level}}</button>}`,
  }),
} satisfies Meta<EffortPanel>;

export const Adjustable: StoryObj<EffortPanel> = {};
export const Unavailable: StoryObj<EffortPanel> = {
  args: { level: 'off', adjustable: false, unavailable: 'This model has a fixed effort level.' },
};
export const Levels: StoryObj<EffortPanel> = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [FlaskIcon] },
    props: { levels: THINKING_LEVELS },
    template: `<div class="flex gap-5 flex-wrap">
      @for(level of levels;track level) {
        <span class="flex items-center gap-2 t-sm"><pk-flask [level]="level" />{{level}}</span>
      }
    </div>`,
  }),
};
