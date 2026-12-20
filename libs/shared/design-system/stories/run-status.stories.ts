import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkRunRing, PkRunStatus, type PkRunState } from '../src';

const states = [
  'pending',
  'current',
  'running',
  'waiting',
  'done',
  'failed',
  'stopped',
  'discarded',
] satisfies PkRunState[];

export default { title: 'Feedback/Run status' } satisfies Meta;

export const States: StoryObj = {
  args: { size: 16 },
  argTypes: { size: { control: { type: 'range', min: 12, max: 32 } } },
  render: (args) => ({
    moduleMetadata: { imports: [PkRunStatus] },
    props: { ...args, states },
    template: `
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-5">
        @for(state of states; track state) {
          <div class="flex items-center gap-2"><pk-run-status [state]="state" [label]="state" [size]="size" />{{state}}</div>
        }
      </div>`,
  }),
};

export const ContextRing: StoryObj<PkRunRing> = {
  args: { percent: 42, size: 24, running: true },
  argTypes: {
    percent: { control: { type: 'range', min: 0, max: 100 } },
    size: { control: { type: 'range', min: 16, max: 64 } },
    running: { control: 'boolean' },
  },
  render: (args) => ({
    moduleMetadata: { imports: [PkRunRing] },
    props: args,
    template: `
      <div class="flex items-center gap-3 mb-6">
        <pk-run-ring [running]="running" [percent]="percent" [size]="size" class="text-primary" />
        <span>{{running ? 'Running' : 'Idle'}} · {{percent}}% context used</span>
      </div>
      <div class="flex flex-wrap gap-5">
        @for(level of [null, 0, 40, 70, 90, 100]; track level){
          <div class="flex items-center gap-2"><pk-run-ring [percent]="level" />{{level === null ? 'Unknown' : level + '%'}}</div>
        }
      </div>`,
  }),
};

export const ContextMeter: StoryObj = {
  args: { threshold: 85 },
  argTypes: { threshold: { name: 'Compaction threshold', control: { type: 'range', min: 0, max: 100 } } },
  render: (args) => ({
    props: args,
    template: `
      <div class="grid justify-items-start gap-2">
        @for(level of [0,40,70,90,100];track level){
          <span class="pk-meter" [attr.data-level]="level >= 90 ? 'error' : level >= 70 ? 'warning' : null">
            <span class="track"><span class="fill" [style.width.%]="level"></span><span class="tick" [style.left.%]="threshold"></span></span>
            {{level}}% used
          </span>
        }
        <div class="pk-tip"><p>The tick marks the compaction threshold at <b>{{threshold}}%</b>.</p></div>
      </div>`,
  }),
};
