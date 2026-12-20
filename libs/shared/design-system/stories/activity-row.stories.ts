import type { Meta, StoryObj } from '@storybook/angular-vite';
import { moduleMetadata } from '@storybook/angular-vite';
import { PkActivityRow, PkToolOutput } from '../src';

const testRun = [
  ' \u001b[32m✓\u001b[0m src/cloud-host/cloud-run-policy.spec.ts \u001b[2m(14 tests) 38ms\u001b[0m',
  ' \u001b[32m✓\u001b[0m src/pi/read-only-tools.spec.ts \u001b[2m(28 tests) 52ms\u001b[0m',
  '',
  ' \u001b[2mTest Files\u001b[0m  \u001b[1m\u001b[32m2 passed\u001b[0m (2)',
  ' \u001b[2m     Tests\u001b[0m  \u001b[1m\u001b[32m42 passed\u001b[0m (42)',
].join('\n');

const patch = [
  { kind: 'hunk', text: '@@ -41,7 +41,7 @@ export function allowsRun(policy, tool) {' },
  { kind: 'block', text: "  if (policy.mode === 'open') return true;" },
  { kind: 'del', text: '-  return READ_ONLY_TOOLS.has(tool);' },
  { kind: 'add', text: '+  return READ_ONLY_TOOLS.has(tool) || policy.allow.includes(tool);' },
  { kind: 'block', text: '}' },
];

const meta = {
  title: 'Conversation/Activity Row',
  component: PkActivityRow,
  decorators: [moduleMetadata({ imports: [PkActivityRow] })],
  argTypes: {
    state: { control: 'inline-radio', options: ['running', 'done', 'error'] },
    tool: { control: 'text' },
    target: { control: 'text' },
    sub: { control: 'text' },
    expandable: { control: 'boolean' },
    expanded: { control: 'boolean' },
  },
  args: {
    state: 'done',
    tool: 'read',
    target: 'apps/backend/src/pi/run-policy.ts',
    expandable: false,
    expanded: false,
  },
} satisfies Meta<PkActivityRow>;

export default meta;
type Story = StoryObj<PkActivityRow>;

const row =
  (stat: string): Story['render'] =>
  (args) => ({
    props: { ...args, stat },
    template: `
      <div class="pk-activity">
        <pk-activity-row [state]="state" [tool]="tool" [target]="target" [sub]="sub">
          <span stat>{{ stat }}</span>
        </pk-activity-row>
      </div>`,
  });

export const Done: Story = { render: row('214 lines') };

export const Failed: Story = {
  args: { state: 'error', tool: 'bash', target: 'pnpm nx lint backend' },
  render: row('exit 1 · 4.2s'),
};

export const Running: Story = {
  args: {
    state: 'running',
    tool: 'bash',
    target: 'pnpm nx test backend',
    sub: 'RUN src/rooms/room-lead.service.spec.ts',
  },
  render: (args) => ({
    props: { ...args, stopped: false },
    template: `
      <div class="pk-activity">
        <pk-activity-row
          [state]="stopped ? 'error' : state"
          [tool]="tool"
          [target]="target"
          [sub]="stopped ? 'Stopped by you after 41s' : sub"
        >
          <button actions type="button" class="btn btn-xs" (click)="stopped = !stopped">
            {{ stopped ? 'Run again' : 'Stop' }}
          </button>
        </pk-activity-row>
      </div>`,
  }),
};

export const Expandable: Story = {
  args: { tool: 'bash', target: 'pnpm nx test backend', expandable: true, expanded: true },
  decorators: [moduleMetadata({ imports: [PkToolOutput] })],
  render: (args) => ({
    props: { ...args, output: testRun },
    template: `
      <div class="pk-activity">
        <pk-activity-row
          [state]="state"
          [tool]="tool"
          [target]="target"
          [sub]="sub"
          [expandable]="expandable"
          [(expanded)]="expanded"
        >
          <span stat>42 passed · 1.8s</span>
          @if (expanded) {
            <pk-tool-output [text]="output" />
          }
        </pk-activity-row>
      </div>`,
  }),
};

export const List: Story = {
  render: () => ({
    props: { open: true, patch },
    template: `
      <div class="pk-activity">
        <pk-activity-row tool="read" target="apps/backend/src/pi/run-policy.ts">
          <span stat>214 lines</span>
        </pk-activity-row>
        <pk-activity-row tool="edit" target="apps/backend/src/pi/run-policy.ts" [expandable]="true" [(expanded)]="open">
          <span stat>+1 −1</span>
          @if (open) {
            <div class="pk-out patch"><pre class="text-xs">@for (line of patch; track $index) {<span [class]="line.kind">{{ line.text }}</span>}</pre></div>
          }
        </pk-activity-row>
        <pk-activity-row state="error" tool="bash" target="pnpm nx lint backend">
          <span stat>exit 1 · 4.2s</span>
        </pk-activity-row>
        <pk-activity-row state="running" tool="bash" target="pnpm nx test backend" sub="RUN src/pi/read-only-tools.spec.ts" />
      </div>`,
  }),
};
