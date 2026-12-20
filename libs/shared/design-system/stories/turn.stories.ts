import type { Meta, StoryObj } from '@storybook/angular-vite';
import { moduleMetadata } from '@storybook/angular-vite';
import { PkActivityRow, PkApproval, PkIcon, PkTip, PkMarker, PkThink, PkToolOutput, PkTurn } from '../src';

const testRun = [
  '\u001b[2m$ pnpm nx test backend\u001b[0m',
  ' \u001b[32m✓\u001b[0m src/cloud-host/cloud-run-policy.spec.ts \u001b[2m(14 tests) 38ms\u001b[0m',
  ' \u001b[32m✓\u001b[0m src/pi/read-only-tools.spec.ts \u001b[2m(28 tests) 52ms\u001b[0m',
  '',
  ' \u001b[2mTest Files\u001b[0m  \u001b[1m\u001b[32m2 passed\u001b[0m (2)',
  ' \u001b[2m     Tests\u001b[0m  \u001b[1m\u001b[32m42 passed\u001b[0m (42)',
].join('\n');

const meta = {
  title: 'Conversation/Turn',
  component: PkTurn,
  decorators: [moduleMetadata({ imports: [PkTurn] })],
  argTypes: { role: { control: 'inline-radio', options: ['user', 'pi'] } },
  args: { role: 'pi' },
  render: (args) => ({
    props: args,
    template: `
      <pk-turn [role]="role">
        @if (role === 'user') {
          <div class="pk-user" tabindex="0">The nightly Cloud build fails on Linux during workspace install. Can you find out why and fix it?</div>
        } @else {
          <div class="prose" tabindex="0">
            <p>The Linux runner installed the workspace before the Git checkout had finished, so pnpm never saw the lockfile.</p>
            <p>I moved the checkout ahead of the install. Two files changed.</p>
            <ul>
              <li><code>.github/workflows/cloud-nightly.yml</code></li>
              <li><code>tools/ci/install-workspace.sh</code></li>
            </ul>
          </div>
        }
        <div class="pk-when">Today at 9.41 am</div>
      </pk-turn>`,
  }),
} satisfies Meta<PkTurn>;

export default meta;
type Story = StoryObj<PkTurn>;

export const Assistant: Story = {};

export const User: Story = { args: { role: 'user' } };

export const Streaming: Story = {
  render: (args) => ({
    props: args,
    template: `
      <pk-turn [role]="role">
        <div class="prose pk-caret">
          <p>The workflow file runs the install step first. Reading the checkout action next</p>
        </div>
      </pk-turn>`,
  }),
};

export const Conversation: Story = {
  tags: ['full-page'],
  decorators: [moduleMetadata({ imports: [PkActivityRow, PkApproval, PkMarker, PkThink, PkToolOutput] })],
  render: () => ({
    props: { open: false, answer: '', output: testRun },
    template: `
      <div>
        <pk-turn [role]="'user'">
          <div class="pk-user" tabindex="0">The nightly Cloud build fails on Linux during workspace install. Can you find out why and fix it?</div>
          <div class="pk-when">Today at 9.41 am</div>
        </pk-turn>
        <pk-turn>
          <pk-think label="Thought for 6s" meta="640 chars">
            <p>The log stops at pnpm install with a missing lockfile. Only the Linux job runs the install before the checkout.</p>
            <p>Swapping the two steps should be enough. The policy tests cover the runner paths, so I will run those after the edit.</p>
          </pk-think>
          <div class="pk-activity">
            <pk-activity-row tool="read" target=".github/workflows/cloud-nightly.yml"><span stat>96 lines</span></pk-activity-row>
            <pk-activity-row tool="edit" target=".github/workflows/cloud-nightly.yml"><span stat>+4 −4</span></pk-activity-row>
            <pk-activity-row tool="bash" target="pnpm nx test backend" [expandable]="true" [(expanded)]="open">
              <span stat>42 passed · 1.8s</span>
              @if (open) {
                <pk-tool-output [text]="output" />
              }
            </pk-activity-row>
          </div>
          <div class="prose" tabindex="0">
            <p>The checkout now runs before the install and the policy tests pass. Open the bash row above to see the full run.</p>
          </div>
          <div class="pk-when">Today at 9.43 am · 2.1k tokens</div>
        </pk-turn>
        <pk-marker class="my-4">Context compacted</pk-marker>
        <pk-turn [role]="'user'">
          <div class="pk-user" tabindex="0">Looks good. Push it to a branch so I can open a pull request.</div>
          <div class="pk-when">Today at 9.47 am</div>
        </pk-turn>
        <pk-turn>
          <pk-approval
            question="Allow pi to push to origin?"
            detail="git push --set-upstream origin fix/linux-workspace-install"
            from="Asked by the git-guard extension"
            (allow)="answer = 'Allow'"
            (deny)="answer = 'Deny'"
          />
          <div class="flex items-center gap-3 text-sm">
            <span role="status">{{ answer ? 'You answered ' + answer : 'Waiting for your answer' }}</span>
            <button type="button" class="btn btn-sm btn-ghost" [disabled]="!answer" (click)="answer = ''">Reset</button>
          </div>
        </pk-turn>
      </div>`,
  }),
};

export const WorkGroup: Story = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkToolOutput, PkIcon] },
    props: { open: true, output: testRun },
    template: `
      <pk-turn role="pi">
        <button class="pk-work" [attr.aria-expanded]="open" (click)="open = !open">
          <span class="chev" aria-hidden="true">›</span><span class="dot running"></span>Running checks · 3 steps
        </button>
        @if(open) {
          <details class="pk-work-row" open>
            <summary><span class="dot" data-state="done"></span><span class="lbl">Test</span><span class="hint">pnpm nx test backend</span><span class="m">1.8 s</span><span class="chev">›</span></summary>
            <div class="body"><pk-tool-output [text]="output" /></div>
          </details>
          <details class="pk-work-row">
            <summary><span class="dot" data-state="error"></span><span class="lbl">Lint</span><span class="hint">src/main.ts</span><span class="m">Exit 1</span><span class="chev">›</span></summary>
            <div class="body"><pk-tool-output text="Remove the unused import on line 3." /></div>
          </details>
          <details class="pk-work-row">
            <summary><span class="dot" data-state="running"></span><span class="lbl">Build</span><span class="live">Compiling…</span><span class="chev">›</span></summary>
            <div class="body"><pk-tool-output text="Building the application " [live]="true" /></div>
          </details>
        }
      </pk-turn>
      <pk-turn role="user">
        <details class="pk-work-row single pk-from-agent">
          <summary><pk-icon name="agents" class="glyph" /><span class="lbl">From Reviewer</span>
            <span class="hint plain">One unused import</span><span class="chev">›</span></summary>
          <div class="body prose">One unused import in src/main.ts. All tests passed.</div>
        </details>
      </pk-turn>`,
  }),
};

export const MessageActions: Story = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkIcon, PkTip] },
    props: { pinned: false, editing: false, message: 'Review the keyboard shortcuts.' },
    template: `
      <div class="pk-messages">
        <pk-turn role="user" class="pk-hot">
          <div class="pk-user">
            @if(editing) {
              <textarea #draft class="textarea w-full" aria-label="Edit message" [value]="message"></textarea>
              <button class="btn btn-sm" (click)="message = draft.value; editing = false">Save</button>
            } @else { {{message}} }
          </div>
          <div class="pk-when">Today · 9.41 am {{pinned ? '· Pinned' : ''}}</div>
          <div class="pk-actions"><div>
            <button aria-label="Edit message" pkTip="Edit message" (click)="editing = !editing"><pk-icon name="pencil" /></button>
            <button aria-label="Pin message" pkTip="Pin message" [attr.aria-pressed]="pinned" (click)="pinned = !pinned">
              <pk-icon [name]="pinned ? 'pin-filled' : 'pin'" />
            </button>
          </div></div>
        </pk-turn>
      </div>`,
  }),
};
