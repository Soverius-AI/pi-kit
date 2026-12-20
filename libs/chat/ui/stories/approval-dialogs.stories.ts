import type { Meta, StoryObj } from '@storybook/angular-vite';
import type { PiDialogAnswer } from '@pi-kit/protocol';
import { PiDialog } from '../src/lib/interrupt-blocks';

export default {
  title: 'Conversation/Approval dialogs',
  component: PiDialog,
  parameters: { controls: { include: ['request', 'more', 'timeout'] } },
  render: (args) => ({
    props: {
      ...args,
      result: null,
      describe: (answer: PiDialogAnswer) =>
        'value' in answer ? answer.value : answer.confirmed ? 'Confirmed' : 'Declined',
    },
    template: `
      @if (result === null) {
        <pk-pi-dialog [request]="request" [more]="more" [timeout]="timeout"
          (answered)="result = describe($event)" (dismissed)="result = 'Dismissed'" />
      } @else {
        <div class="flex items-start gap-3">
          <output class="whitespace-pre-wrap break-words">{{result}}</output>
          <button type="button" class="btn btn-sm" (click)="result = null">Ask again</button>
        </div>
      }`,
  }),
} satisfies Meta<PiDialog>;

type Story = StoryObj<PiDialog>;
export const TimedConfirmation: Story = {
  args: {
    request: {
      method: 'confirm',
      title: 'Replace the draft?',
      message: 'Your earlier notes will be overwritten.',
      source: 'release-notes',
    },
    timeout: '30s',
  },
};
export const AgentQuestion: Story = {
  args: {
    request: {
      method: 'select',
      title: 'Which checks should I run?',
      options: ['Unit tests', 'Browser tests', 'Both'],
      agent: 'Reviewer',
    },
  },
};
export const RoomPermission: Story = {
  args: {
    request: {
      method: 'select',
      title: 'Allow this Notes action?',
      message: 'List notes in this room',
      options: ['Allow', 'Always allow in this room', 'Decline'],
      tool: 'notes.list',
    },
    more: {
      label: 'View request',
      text: 'Requested by the room assistant\nnotes.list({ "limit": 5 })',
      optionLabels: ['Allow once', 'Always allow in this room', 'Don’t allow'],
      toolPrompt: true,
    },
  },
};
export const Input: Story = {
  args: {
    request: { method: 'input', title: 'What should the new branch be called?', placeholder: 'feature/navigation' },
  },
};
export const Editor: Story = {
  args: {
    request: {
      method: 'editor',
      title: 'Edit release notes',
      prefill: '# Notes\n\n- Preserve keyboard focus when switching tabs.',
    },
  },
};
