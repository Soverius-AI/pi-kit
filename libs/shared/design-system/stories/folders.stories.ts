import type { Meta, StoryObj } from '@storybook/angular-vite';
import { expect, userEvent, within } from 'storybook/test';
import { PkFolderTree, type PkFolderNode } from '../src';

const paths: Record<string, string[]> = {
  '': ['apps', 'libs', 'doc', 'private', '.github'],
  apps: ['renderer', 'remote-client'],
  libs: ['chat', 'shared', 'threads'],
  'libs/shared': ['design-system', 'i18n'],
  doc: ['docs', 'designs'],
};

function folders(path: string): PkFolderNode[] {
  return (paths[path] ?? []).map((name) => ({ name, path: path ? path + '/' + name : name }));
}

export default {
  title: 'Navigation/Folder tree',
  component: PkFolderTree,
  parameters: { controls: { include: ['folders', 'selected', 'disabled', 'showHidden'] } },
  args: { folders: folders(''), selected: 'libs', disabled: false, showHidden: false },
  argTypes: { showHidden: { control: 'boolean' }, disabled: { control: 'boolean' } },
  render: (args) => ({
    props: {
      ...args,
      load:
        args.loadChildren ??
        (async (path: string) => {
          if (path === 'private') throw new Error('Permission denied');
          return folders(path);
        }),
    },
    template: `
      <div class="max-w-sm">
        <pk-folder-tree [folders]="folders" [(selected)]="selected" [loadChildren]="load" [disabled]="disabled"
          [showHidden]="showHidden" scope="workspace" label="Project folders"
          loadingLabel="Loading folders…" emptyLabel="No subfolders" errorLabel="Cannot read this folder" />
        <output class="block mt-4 mono muted">{{selected}}</output>
      </div>`,
  }),
} satisfies Meta<PkFolderTree>;

export const Project: StoryObj<PkFolderTree> = {};
export const HiddenFolders: StoryObj<PkFolderTree> = { args: { showHidden: true } };
export const Empty: StoryObj<PkFolderTree> = { args: { folders: [], selected: '' } };

export const Disabled: StoryObj<PkFolderTree> = { args: { disabled: true } };

export const ReadError: StoryObj<PkFolderTree> = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByTitle('private'));
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Cannot read this folder');
  },
};

export const Loading: StoryObj<PkFolderTree> = {
  args: {
    loadChildren: (_path, signal) =>
      new Promise((resolve) => {
        // Hold the loading state until the preview unmounts or the request is cancelled.
        signal.addEventListener('abort', () => resolve([]), { once: true });
      }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByTitle('libs'));
    await expect(await canvas.findByText('Loading folders…')).toBeVisible();
  },
};
