import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkDiagnostics, PkNotice } from '../src';

export default {
  title: 'Feedback/Notices',
  component: PkNotice,
  argTypes: {
    tone: { control: 'inline-radio', options: ['info', 'warning', 'error'] },
    text: { control: 'text' },
    detail: { control: 'text' },
  },
} satisfies Meta<PkNotice>;

export const Information: StoryObj<PkNotice> = {
  args: { tone: 'info', text: 'Your changes will apply to new threads.' },
};
export const Warning: StoryObj<PkNotice> = {
  args: { tone: 'warning', text: 'The build server is offline. Reconnect it to continue.' },
};
export const Error: StoryObj<PkNotice> = {
  args: {
    tone: 'error',
    text: 'The file changed on disk. Reload it before saving.',
    detail: 'src/project-switcher.ts',
  },
};

const startup = [
  { level: 'info', message: 'Loaded 3 project tools' },
  { level: 'warning', message: 'Skipped missing folder ./extensions' },
  { level: 'error', message: 'Invalid JSON in settings.json on line 12' },
] as const;

export const Diagnostics: StoryObj = {
  args: { items: startup },
  argTypes: { items: { control: 'object' } },
  render: (args) => ({
    moduleMetadata: { imports: [PkDiagnostics] },
    props: { ...args, visible: true },
    template: `
      @if (visible) {
        <pk-diagnostics title="Project startup" [items]="items"
          [levelLabels]="{info:'Info', warning:'Warning', error:'Error'}" dismissLabel="Dismiss" (dismissed)="visible = false" />
      } @else { <button class="btn btn-sm" (click)="visible = true">Show diagnostics</button> }`,
  }),
};

export const WarningDiagnostics: StoryObj = { ...Diagnostics, args: { items: startup.slice(0, 2) } };
export const InfoDiagnostics: StoryObj = { ...Diagnostics, args: { items: startup.slice(0, 1) } };

export const LongDetail: StoryObj<PkNotice> = {
  args: {
    tone: 'warning',
    text: 'This file moved while the editor was open.',
    detail:
      'projects/pi-kit/apps/renderer/src/app/workspace/keyboard-navigation/preferences/sidebar/project-switcher/project-switcher.spec.ts',
  },
};
