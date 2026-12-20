import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkChoice, PkIcon, PkItem, PkQuota } from '../src';

export default {
  title: 'Workflows/Settings rows',
  args: { used: 38 },
  argTypes: { used: { control: { type: 'range', min: 0, max: 100 } } },
  render: (args) => ({
    moduleMetadata: { imports: [PkItem, PkQuota, PkIcon] },
    props: { ...args, enabled: true },
    template: `
      <section class="pk-group">
        <div pkItem letters="OR">
          <ng-container nm>OpenRouter <span class="chip ok">Connected</span></ng-container>
          <span ds>Personal account</span>
          <pk-quota extra name="Weekly usage" [used]="used" resets="Monday" />
        </div>
        <div pkItem [dimmed]="!enabled">
          <pk-icon tile name="monitor" />
          <span nm>Local models</span>
          <span ds>{{enabled ? 'Available on this computer' : 'Disabled'}}</span>
          <input act type="checkbox" class="toggle toggle-sm" aria-label="Enable local models"
            [checked]="enabled" (change)="enabled = !enabled" />
        </div>
      </section>`,
  }),
} satisfies Meta;

export const Connected: StoryObj = {};
export const NearLimit: StoryObj = { args: { used: 88 } };

export const ProviderStates: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkItem, PkQuota] },
    template: `
      <section class="pk-group">
        <div pkItem letters="ST"><span nm>Studio <span class="chip ok">Connected</span></span>
          <span ds>No requests yet</span><pk-quota extra name="Weekly usage" [used]="0" /></div>
        <div pkItem letters="CI"><span nm>Build server <span class="chip warn">Near limit</span></span>
          <span ds>20 requests left</span><pk-quota extra name="Weekly usage" [used]="80" resets="Monday" /></div>
        <div pkItem letters="QA"><span nm>Testing <span class="chip err">Limit reached</span></span>
          <span ds>No requests left</span><pk-quota extra name="Weekly usage" [used]="100" resets="Friday" /></div>
        <div pkItem letters="LA" [dimmed]="true"><span nm>Lab <span class="chip off">Disabled</span></span>
          <span ds>Managed by your workspace</span><input act type="checkbox" class="toggle toggle-sm" disabled aria-label="Enable lab" /></div>
      </section>`,
  }),
};

export const ChoiceTiles: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkChoice, PkIcon] },
    props: { local: true },
    template: `
      <div class="pk-choices" role="group" aria-label="Workspace location">
        <button pkChoice [pressed]="local" [recommended]="true" (click)="local = true">
          <pk-icon tile name="monitor" /><span t>This computer</span><span d>Use the current folder</span>
        </button>
        <button pkChoice [pressed]="!local" (click)="local = false">
          <pk-icon tile name="git-branch" /><span t>New worktree</span><span d>Keep changes separate</span>
        </button>
      </div>`,
  }),
};
