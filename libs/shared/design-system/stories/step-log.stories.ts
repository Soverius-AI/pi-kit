import type { Meta, StoryObj } from '@storybook/angular-vite';
import { expect, userEvent, within } from 'storybook/test';
import { PkStepLog, type PkStep } from '../src';

const steps: PkStep[] = [
  {
    id: 'install',
    name: 'Install',
    icon: 'terminal',
    tag: 'Setup',
    detail: 'pnpm install',
    state: 'done',
    stateLabel: 'Done',
    output: 'Lockfile is up to date',
    duration: '4s',
  },
  {
    id: 'check',
    name: 'Check',
    icon: 'code',
    tag: 'Types',
    detail: 'pnpm tsc --noEmit',
    state: 'failed',
    stateLabel: 'Failed',
    output: "src/index.ts(12,9) TS2304: Cannot find name 'project'.",
    duration: '2s',
  },
  {
    id: 'test',
    name: 'Test',
    icon: 'flask',
    tag: 'Unit',
    detail: 'pnpm test',
    state: 'pending',
    stateLabel: 'Pending',
    output: null,
    duration: '—',
  },
];

export default {
  title: 'Feedback/Step log',
  component: PkStepLog,
  args: { emptyOutput: 'No output', steps },
  argTypes: { steps: { control: 'object' }, emptyOutput: { control: 'text' } },
} satisfies Meta<PkStepLog>;

export const FailedCheck: StoryObj<PkStepLog> = {};

const checked: PkStep = { ...steps[1], state: 'done', stateLabel: 'Done', output: null };
export const InProgress: StoryObj<PkStepLog> = {
  args: {
    steps: [
      steps[0],
      checked,
      { ...steps[2], state: 'running', stateLabel: 'Running', output: 'Running 12 tests…', duration: '1s' },
    ],
  },
};

export const Successful: StoryObj<PkStepLog> = {
  args: {
    steps: [
      steps[0],
      checked,
      { ...steps[2], state: 'done', stateLabel: 'Done', output: '12 tests passed', duration: '3s' },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByText('Check'));
    await expect(canvas.getByText('No output')).toBeVisible();
  },
};

export const Interrupted: StoryObj<PkStepLog> = {
  args: {
    steps: [
      steps[0],
      { ...steps[1], state: 'stopped', stateLabel: 'Stopped', output: 'Stopped by user' },
      { ...steps[2], state: 'discarded', stateLabel: 'Discarded' },
    ],
  },
};

export const Waiting: StoryObj<PkStepLog> = {
  args: {
    steps: [
      { ...steps[0], state: 'current', stateLabel: 'Current', duration: '—', output: null },
      { ...steps[1], state: 'waiting', stateLabel: 'Waiting', duration: '—', output: 'Waiting for approval' },
      steps[2],
    ],
  },
};
