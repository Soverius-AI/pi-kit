import type { Meta, StoryObj } from '@storybook/angular-vite';
import { expect, userEvent, within } from 'storybook/test';
import { PkTabPanel, PkTabs } from '../src';

export default {
  title: 'Controls/Tabs',
  component: PkTabs,
  args: { label: 'Thread details', value: 'notes' },
  argTypes: { value: { control: 'radio', options: ['notes', 'changes'] } },
  render: (args) => ({
    moduleMetadata: { imports: [PkTabPanel] },
    props: args,
    template: `
      <pk-tabs [label]="label" [(value)]="value">
        <pk-tab-panel label="Notes" value="notes">
          <textarea class="textarea w-full" aria-label="Draft note" placeholder="Write a note, then switch tabs"></textarea>
        </pk-tab-panel>
        <pk-tab-panel label="Checks" value="checks" [disabled]="true">Checks unavailable</pk-tab-panel>
        <pk-tab-panel label="Changes" value="changes" [count]="2">
          <div class="mono">project-switcher.ts<br />project-switcher.spec.ts</div>
        </pk-tab-panel>
      </pk-tabs>`,
  }),
} satisfies Meta<PkTabs>;

export const ThreadDetails: StoryObj<PkTabs> = {};

export const KeyboardNavigation: StoryObj<PkTabs> = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const draft = canvas.getByRole('textbox');
    await userEvent.type(draft, 'Keep this draft');
    await userEvent.click(canvas.getByRole('tab', { name: 'Notes' }));
    await userEvent.keyboard('{ArrowRight}');
    await expect(canvas.getByRole('tab', { name: /Changes/ })).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}');
    await expect(draft).toBeVisible();
    await expect(draft).toHaveValue('Keep this draft');
  },
};

/** The `line` variant: an underline under the selected tab, for the sections of one page (a project's settings). */
export const Line: StoryObj<PkTabs> = {
  args: { label: 'Project settings', value: 'general' },
  argTypes: { value: { control: 'radio', options: ['general', 'worktrees', 'sessions'] } },
  render: (args) => ({
    props: args,
    moduleMetadata: { imports: [PkTabPanel] },
    template: `
      <pk-tabs [label]="label" variant="line" [(value)]="value">
        <pk-tab-panel label="General" value="general">Sidebar, new threads, permissions.</pk-tab-panel>
        <pk-tab-panel label="Worktrees" value="worktrees">Defaults, setup scripts, open worktrees.</pk-tab-panel>
        <pk-tab-panel label="Sessions" value="sessions">Imported copies.</pk-tab-panel>
      </pk-tabs>`,
  }),
};

/** Unknown saved selections fall back to the first enabled tab. Zero is a visible count. */
export const Counts: StoryObj<PkTabs> = {
  args: { label: 'Review queue', value: 'archived' },
  argTypes: { value: { control: 'select', options: ['archived', 'new', 'active', 'done'] } },
  render: (args) => ({
    props: args,
    moduleMetadata: { imports: [PkTabPanel] },
    template: `
      <pk-tabs [label]="label" [(value)]="value">
        <pk-tab-panel label="New" value="new" [count]="0">Nothing new.</pk-tab-panel>
        <pk-tab-panel label="Active" value="active" [count]="12">12 reviews in progress.</pk-tab-panel>
        <pk-tab-panel label="Done" value="done" [count]="120">120 completed reviews.</pk-tab-panel>
      </pk-tabs>`,
  }),
};
