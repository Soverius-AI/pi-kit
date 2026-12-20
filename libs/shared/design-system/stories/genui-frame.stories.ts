import type { Meta, StoryObj } from '@storybook/angular-vite';
import { moduleMetadata } from '@storybook/angular-vite';
import { PkGenUiFrame, PkShimmer } from '../src';

const tones = ['success', 'warning', 'error', 'info', 'neutral'];

const frame = (content: string) => `
  <pk-genui-frame [title]="title" [sub]="sub" [badge]="badge" [badgeTone]="badgeTone" [label]="label" [dot]="dot">
    ${content}
  </pk-genui-frame>`;

const meta = {
  title: 'Conversation/Gen UI Frame',
  component: PkGenUiFrame,
  decorators: [moduleMetadata({ imports: [PkGenUiFrame] })],
  argTypes: {
    title: { control: 'text' },
    sub: { control: 'text' },
    badge: { control: 'text' },
    badgeTone: { control: 'select', options: tones },
    label: { control: 'text' },
    dot: { control: 'select', options: tones },
  },
  args: { title: 'Release window', label: 'Rendered from A2UI', badgeTone: 'neutral' },
} satisfies Meta<PkGenUiFrame>;

export default meta;
type Story = StoryObj<PkGenUiFrame>;

export const A2ui: Story = {
  args: { badge: '3 options', badgeTone: 'info' },
  render: (args) => ({
    props: {
      ...args,
      slots: ['Tonight after the nightly build', 'Tuesday morning', 'Thursday afternoon'],
      picked: 'Tuesday morning',
      confirmed: '',
    },
    template: frame(`
      <fieldset class="flex flex-col gap-2 p-4">
        <legend class="pb-2 text-sm font-medium">When should we release the Cloud update?</legend>
        @for (slot of slots; track slot) {
          <label class="flex items-center gap-2 text-sm">
            <input type="radio" name="release-window" class="radio radio-sm" [checked]="picked === slot" (change)="picked = slot" />
            {{ slot }}
          </label>
        }
        <div class="flex flex-wrap items-center gap-3 pt-2">
          <button type="button" class="btn btn-sm btn-primary" (click)="confirmed = picked">Confirm window</button>
          <span class="text-sm" role="status">{{ confirmed ? 'Selected ' + confirmed : 'Choose a release window' }}</span>
        </div>
      </fieldset>`),
  }),
};

export const McpApp: Story = {
  args: { title: 'Linear', sub: 'list_issues', dot: 'success', label: 'MCP app, sandboxed' },
  render: (args) => ({
    props: {
      ...args,
      issues: [
        { id: 'CLD-412', title: 'Nightly build fails on Linux during workspace install', state: 'In review' },
        { id: 'CLD-409', title: 'Prompt cache is dropped when workspace activity changes', state: 'Done' },
        { id: 'CLD-398', title: 'Simplified Chinese strings for the add computer wizard', state: 'Done' },
      ],
    },
    template: frame(`
      <ul class="text-sm">
        @for (issue of issues; track issue.id) {
          <li class="flex items-center gap-3 border-t border-base-300 px-4 py-2 first:border-t-0">
            <code class="shrink-0 text-xs">{{ issue.id }}</code>
            <span class="min-w-0 flex-1 truncate">{{ issue.title }}</span>
            <span class="badge badge-sm shrink-0">{{ issue.state }}</span>
          </li>
        }
      </ul>`),
  }),
};

export const Loading: Story = {
  args: { title: 'Linear', sub: 'list_issues', dot: 'warning', label: 'MCP app, sandboxed' },
  decorators: [moduleMetadata({ imports: [PkShimmer] })],
  render: (args) => ({
    props: args,
    template: frame(`<div class="p-4"><pk-shimmer [rows]="3" label="Loading the Linear app" /></div>`),
  }),
};

export const Failed: Story = {
  args: {
    title: 'Linear',
    sub: 'list_issues',
    dot: 'error',
    badge: 'Failed',
    badgeTone: 'error',
    label: 'MCP app, sandboxed',
  },
  render: (args) => ({
    props: args,
    template: frame(`
      <p class="p-4 text-sm" role="alert">
        The app did not answer within 10 seconds. The tool result is still in the transcript above.
      </p>`),
  }),
};

export const Completed: Story = {
  args: { badge: 'Confirmed', badgeTone: 'success' },
  render: (args) => ({
    props: args,
    template: frame('<p class="p-4 text-sm">Release scheduled for Tuesday morning.</p>'),
  }),
};
export const AwaitingReview: Story = {
  args: { badge: 'Pending', badgeTone: 'warning' },
  render: (args) => ({
    props: args,
    template: frame('<p class="p-4 text-sm">Waiting for the reviewer to approve the release.</p>'),
  }),
};
