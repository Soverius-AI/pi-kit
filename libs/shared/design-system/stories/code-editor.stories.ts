import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkCodeEditor } from '../src';

export default {
  title: 'Controls/Code editor',
  component: PkCodeEditor,
  args: {
    language: 'json',
    highlightLimit: 200_000,
    label: 'Project settings',
    readonly: false,
    value: JSON.stringify({ theme: 'pi-dark', editor: { tabSize: 2, wrap: true } }, null, 2),
  },
  argTypes: {
    language: { control: 'inline-radio', options: ['json', 'yaml', 'markdown', 'text'] },
    readonly: { control: 'boolean' },
    errorLine: { control: 'number' },
    highlightLimit: { control: { type: 'number', min: 0 } },
  },
  render: (args) => ({
    props: { ...args, saved: args.value },
    template: `
      <pk-code-editor #editor [(value)]="value" [highlightLimit]="highlightLimit" [language]="language" [readonly]="readonly" [errorLine]="errorLine"
        [label]="label" (saveRequested)="saved = value" />
      @if (!readonly) {
        <div class="flex flex-wrap gap-2 items-center justify-end mt-3">
          @if(errorLine) {
            <button type="button" class="btn btn-ghost btn-sm mr-auto" (click)="editor.goToLine(errorLine)">Go to line {{errorLine}}</button>
          }
          <span class="t-xs muted" role="status">{{saved === value ? 'No pending edits' : 'Unsaved changes'}}</span>
          <button class="btn btn-sm" (click)="value = saved" [disabled]="saved === value">Revert</button>
          <button class="btn btn-primary btn-sm" (click)="saved = value" [disabled]="saved === value">Save draft</button>
        </div>
      }`,
  }),
} satisfies Meta<PkCodeEditor>;

type Story = StoryObj<PkCodeEditor>;
export const Settings: Story = {};
export const ErrorLine: Story = { args: { value: '{\n  "theme": "pi-light",\n  "wrap": tru\n}', errorLine: 3 } };
export const ReadOnly: Story = {
  args: {
    readonly: true,
    language: 'markdown',
    label: 'Release notes',
    value: '# Release notes\n\n- Switch tabs with **arrow keys**.\n- Keep unsaved drafts.',
  },
};

export const Yaml: Story = {
  name: 'YAML',
  args: {
    language: 'yaml',
    label: 'Build steps',
    value: 'name: Checks\non: push\nsteps:\n  - run: pnpm install\n  - run: pnpm test',
  },
};
export const PlainText: Story = {
  args: {
    language: 'text',
    label: 'Release checklist',
    value: 'Check the release notes\nReview the generated files\nTag the release',
  },
};

/** Lower the highlighting limit so the fallback can be inspected with a short file. */
export const OverHighlightLimit: Story = { args: { highlightLimit: 32 } };
