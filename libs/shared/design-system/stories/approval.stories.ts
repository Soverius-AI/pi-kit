import type { Meta, StoryObj } from '@storybook/angular-vite';
import { moduleMetadata } from '@storybook/angular-vite';
import { expect, userEvent, within } from 'storybook/test';
import { PkApproval } from '../src';

const meta = {
  title: 'Conversation/Approval',
  component: PkApproval,
  decorators: [moduleMetadata({ imports: [PkApproval] })],
  argTypes: {
    question: { control: 'text' },
    detail: { control: 'text' },
    more: { control: 'object' },
    from: { control: 'text' },
    hint: { control: 'text' },
    keyboardHint: { control: 'boolean' },
    stacked: { control: 'boolean' },
    confirm: { control: 'boolean' },
    allowLabel: { control: 'text' },
    denyLabel: { control: 'text' },
  },
  args: {
    question: 'Allow pi to run this command?',
    detail: 'pnpm nx build backend --configuration=production',
    from: 'Asked by the permission-gate extension',
    keyboardHint: false,
    stacked: false,
    confirm: true,
  },
} satisfies Meta<PkApproval>;

export default meta;
type Story = StoryObj<PkApproval>;

const status = `
  <div class="mt-3 flex items-center gap-3 text-sm">
    <span role="status">{{ answer ? 'You answered ' + answer : 'Waiting for your answer' }}</span>
    <button type="button" class="btn btn-sm btn-ghost" [disabled]="!answer" (click)="answer = ''">Reset</button>
  </div>`;

const ask =
  (keys = ''): Story['render'] =>
  (args) => ({
    props: { ...args, answer: '' },
    template: `
      <div ${keys}>
        <pk-approval
          [question]="question"
          [detail]="detail"
          [more]="more"
          [from]="from"
          [hint]="hint"
          [keyboardHint]="keyboardHint"
          [stacked]="stacked"
          [confirm]="confirm"
          [allowLabel]="allowLabel"
          [denyLabel]="denyLabel"
          (allow)="answer = allowLabel || 'Allow'"
          (deny)="answer = denyLabel || 'Deny'"
        />
      </div>${status}`,
  });

export const Default: Story = { render: ask() };

export const FinePrint: Story = {
  args: {
    question: 'Allow pi to call create_issue on the Linear server?',
    detail: 'Creates one issue in the Cloud team backlog',
    more: {
      label: 'Show full arguments',
      text: JSON.stringify(
        {
          team: 'Cloud',
          title: 'Nightly build fails on Linux during workspace install',
          priority: 2,
          labels: ['ci', 'linux'],
          description: 'The checkout step runs after pnpm install on the Linux runner.',
        },
        null,
        2,
      ),
    },
    from: 'Linear MCP server',
  },
  render: ask(),
};

export const AnswerAndReset: Story = {
  render: ask(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Deny' }));
    await expect(await canvas.findByText('You answered Deny')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Reset' }));
    await expect(await canvas.findByText('Waiting for your answer')).toBeVisible();
  },
};

export const KeyboardHint: Story = {
  args: {
    hint: 'Press Y to allow or N to deny while this question has the focus.',
    keyboardHint: true,
  },
  render: ask(`(keydown.y)="answer = 'Allow'" (keydown.n)="answer = 'Deny'"`),
};

export const CustomLabels: Story = {
  args: {
    question: 'Run the database migration now?',
    detail: '0042_room_assistant_threads.sql adds one table and two indexes',
    from: 'Asked by the db-guard extension',
    allowLabel: 'Run once',
    denyLabel: 'Skip this step',
  },
  render: ask(),
};

export const CustomChoice: Story = {
  args: {
    question: 'Where should pi apply the migration?',
    detail: '0042_room_assistant_threads.sql adds one table and two indexes',
    from: 'Asked by the db-guard extension',
    stacked: true,
    confirm: false,
  },
  render: (args) => ({
    props: { ...args, answer: '', choices: ['Local database', 'Staging', 'Nowhere yet'] },
    template: `
      <pk-approval [question]="question" [detail]="detail" [from]="from" [hint]="hint" [stacked]="stacked" [confirm]="confirm">
        <div controls class="flex flex-wrap gap-2">
          @for (choice of choices; track choice) {
            <button type="button" class="btn btn-sm" (click)="answer = choice">{{ choice }}</button>
          }
        </div>
      </pk-approval>${status}`,
  }),
};

export const CustomTextField: Story = {
  args: {
    question: 'What should the new branch be called?',
    detail: 'pi will create it from main and commit the fix there',
    from: 'Asked by the git-guard extension',
    stacked: true,
    confirm: false,
  },
  render: (args) => ({
    props: { ...args, answer: '', branch: 'fix/linux-workspace-install' },
    template: `
      <pk-approval [question]="question" [detail]="detail" [from]="from" [hint]="hint" [stacked]="stacked" [confirm]="confirm">
        <div controls class="flex w-full flex-wrap gap-2">
          <input
            #name
            class="input input-sm min-w-0 flex-1 font-mono"
            aria-label="Branch name"
            [value]="branch"
            (input)="branch = name.value"
            (keydown.enter)="answer = branch.trim() || answer"
          />
          <button type="button" class="btn btn-sm" (click)="answer = 'Cancel'">Cancel</button>
          <button type="button" class="btn btn-sm btn-warning" [disabled]="!branch.trim()" (click)="answer = branch.trim()">
            Create branch
          </button>
        </div>
      </pk-approval>${status}`,
  }),
};

export const Phone: Story = {
  ...KeyboardHint,
  globals: { viewport: { value: '375-812' } },
};
