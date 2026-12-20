import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkToolList, type PkToolListItem } from '../src';

const calls: PkToolListItem[] = [
  { id: 'read', name: 'read', state: 'done', target: 'src/main.ts', stat: '24 lines' },
  {
    id: 'test',
    name: 'bash',
    state: 'error',
    target: 'pnpm test',
    stat: 'Exit 1',
    output: 'Expected "ready", received "pending".',
    note: 'src/main.spec.ts · line 35',
  },
  {
    id: 'retry',
    name: 'bash',
    state: 'running',
    target: 'pnpm test main',
    sub: 'Running 8 tests',
    output: '✓ renders the initial state',
  },
];

export default {
  title: 'Conversation/Tool list',
  component: PkToolList,
  args: { items: calls, nested: false },
  argTypes: { nested: { control: 'boolean' }, items: { control: 'object' } },
} satisfies Meta<PkToolList>;

export const Tools: StoryObj<PkToolList> = {};
export const Nested: StoryObj<PkToolList> = {
  args: {
    items: [
      {
        id: 'agent',
        name: 'agent',
        state: 'running',
        target: 'Check startup behavior',
        stat: '3 tools',
        children: calls,
      },
    ],
  },
};

export const DeepNesting: StoryObj<PkToolList> = {
  args: {
    items: [
      {
        id: 'review',
        name: 'agent',
        target: 'Check the release',
        state: 'running',
        children: [{ id: 'verify', name: 'agent', target: 'Verify startup', state: 'running', children: calls }],
      },
    ],
  },
};
