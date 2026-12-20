import type { Meta, StoryObj } from '@storybook/angular-vite';
import { moduleMetadata } from '@storybook/angular-vite';
import { PkComposerWell, PkIcon } from '../src';

const meta = {
  title: 'Conversation/Composer Well',
  component: PkComposerWell,
  decorators: [moduleMetadata({ imports: [PkComposerWell, PkIcon] })],
  argTypes: { mode: { control: 'inline-radio', options: ['prompt', 'shell'] } },
  args: { mode: 'prompt' },
} satisfies Meta<PkComposerWell>;

export default meta;
type Story = StoryObj<PkComposerWell>;

const well =
  (draft: string, chips: string[] = []): Story['render'] =>
  (args) => ({
    props: { ...args, draft, sent: '', chips: [...chips] },
    template: `
      <pk-composer-well [mode]="draft.startsWith('!') ? 'shell' : mode">
        <div class="pk-chip-strip" [class.empty]="!chips.length">
          @for (chip of chips; track chip) {
            <span class="badge gap-1 font-mono text-xs">
              {{ chip }}
              <button
                type="button"
                class="cursor-pointer px-1"
                [attr.aria-label]="'Remove ' + chip"
                (click)="chips.splice($index, 1); box.focus()"
              >×</button>
            </span>
          }
        </div>
        <textarea
          #box
          rows="2"
          aria-label="Message pi"
          placeholder="Ask pi to change something"
          class="block w-full resize-none bg-transparent px-4 pt-3 outline-none"
          [class.font-mono]="draft.startsWith('!')"
          [value]="draft"
          (input)="draft = box.value"
          (keydown.enter)="$event.preventDefault(); sent = draft.trim() || sent; draft = ''"
        ></textarea>
        <div class="pk-toolbar">
          <div class="grow"></div>
          <button
            type="button"
            class="pk-send"
            aria-label="Send"
            [disabled]="!draft.trim()"
            (click)="sent = draft.trim(); draft = ''; box.focus()"
          ><pk-icon name="arrow-up" /></button>
        </div>
      </pk-composer-well>
      <div class="pk-hint"><span>{{draft.startsWith('!') || mode === 'shell' ? 'Runs in the workspace shell' : 'Enter sends, Shift+Enter adds a line'}}</span></div>
      <p class="mt-3 text-sm" role="status">{{ sent ? 'Sent “' + sent + '”' : 'Nothing sent yet' }}</p>`,
  });

export const Empty: Story = { render: well('') };

export const Draft: Story = {
  render: well('Make the room lead reuse the assistant thread instead of creating a new one.'),
};

export const Shell: Story = {
  args: { mode: 'shell' },
  render: well('!git status --short'),
};

export const WithChipStrip: Story = {
  render: well('Explain why resumed runs are rejected.', [
    '/review',
    '@apps/backend/src/pi/run-policy.ts',
    '@apps/backend/src/cloud-host/cloud-run-policy.middleware.ts',
  ]),
};

export const QueuedMessages: Story = {
  tags: ['full-page'],
  render: (args) => ({
    props: {
      ...args,
      draft: '',
      running: true,
      queue: [
        { kind: 'Steer', text: 'Keep the existing tab order.' },
        { kind: 'Follow-up', text: 'Check the layout at 375 px.' },
      ],
    },
    template: `
      @if(queue.length) {
        <section class="pk-queue" aria-label="Queued messages">
          <div class="head"><b>Queued</b><span class="count">{{queue.length}}</span>
            <button type="button" class="link ml-auto" (click)="queue = []">Clear</button>
          </div>
          @for(message of queue;track message) {
            <div class="item"><div class="row">
              <span class="kind" [class.steer]="message.kind === 'Steer'">{{message.kind}}</span>
              <button class="txt" (click)="draft = message.text; queue.splice($index,1); box.focus()">{{message.text}}</button>
              <span class="acts">
                <button class="btn btn-ghost btn-sm btn-square" [attr.aria-label]="'Remove ' + message.text" (click)="queue.splice($index,1)">
                  <pk-icon name="close" />
                </button>
              </span>
            </div></div>
          }
        </section>
      }
      <pk-composer-well [mode]="mode">
        <textarea #box rows="2" placeholder="Add a follow-up" aria-label="Add a follow-up" [value]="draft" (input)="draft = box.value"></textarea>
        <div class="pk-toolbar">
          <button type="button" class="btn btn-sm" [disabled]="!draft.trim()"
            (click)="queue.push({kind:'Follow-up',text:draft}); draft = ''">Queue</button>
          <div class="grow"></div>
          <button type="button" class="pk-send" [class.stop]="running" [attr.aria-label]="running ? 'Stop' : 'Resume'" (click)="running = !running">
            <pk-icon [name]="running ? 'stop' : 'arrow-up'" />
          </button>
        </div>
      </pk-composer-well>
      <div class="pk-hint" role="status"><span>{{running ? 'Working…' : 'Stopped'}}</span></div>`,
  }),
};
