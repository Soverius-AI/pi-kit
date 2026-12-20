import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PK_ICON_NAMES, PkEmptyState, PkEnvGlyph, PkIcon } from '../src';

export default {
  title: 'Feedback/Empty state',
  component: PkEmptyState,
  args: { heading: 'No threads in this folder yet', text: 'Start a thread with ⌘N.' },
  argTypes: {
    heading: { control: 'text' },
    text: { control: 'text' },
    icon: { control: 'select', options: PK_ICON_NAMES },
  },
} satisfies Meta<PkEmptyState>;

export const NewProject: StoryObj<PkEmptyState> = {};
export const NoResults: StoryObj<PkEmptyState> = {
  args: { heading: 'No files found', text: 'Try another name or clear the search.', icon: 'search' },
};

export const CustomArtAndActions: StoryObj<PkEmptyState> = {
  args: { heading: 'No computers connected', text: 'Connect a computer to start a remote thread.', art: true },
  parameters: { controls: { include: ['heading', 'text', 'art'] } },
  render: (args) => ({
    moduleMetadata: { imports: [PkEnvGlyph, PkIcon] },
    props: { ...args, added: false },
    template: `
      @if(!added) {
        <pk-empty-state [art]="art" [heading]="heading" [text]="text">
          <pk-env-glyph art [size]="56" [look]="{icon:'runner', color:1}" />
          <button actions type="button" class="btn btn-primary btn-sm" (click)="added = true">
            <pk-icon name="plus" />Add computer
          </button>
          <small class="muted">You can disconnect this computer at any time.</small>
        </pk-empty-state>
      } @else {
        <div class="flex items-center gap-3"><span role="status">Studio Mac connected</span>
          <button class="btn btn-sm" (click)="added = false">Disconnect</button>
        </div>
      }`,
  }),
};
