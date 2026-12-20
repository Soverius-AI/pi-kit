import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PK_ICON_NAMES, PkFileIcon, PkIcon, PkSessionSearch, type PkFileIconKind } from '../src';

export default { title: 'Foundations/Icons' } satisfies Meta;

export const Catalog: StoryObj = {
  args: { size: 20 },
  argTypes: { size: { control: { type: 'range', min: 12, max: 48, step: 2 } } },
  render: (args) => ({
    moduleMetadata: { imports: [PkIcon, PkSessionSearch] },
    props: {
      ...args,
      names: PK_ICON_NAMES,
      query: '',
      filter: (query: string) => PK_ICON_NAMES.filter((name) => name.includes(query.toLowerCase().trim())),
    },
    template: `
      <h1 class="t-xl mb-4">Icons <span class="muted t-sm">{{names.length}}</span></h1>
      <label pkSessionSearch for="icons" label="Find an icon" [(query)]="query"></label>
      <div class="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-2 mt-4">
        @for(name of filter(query); track name) {
            <div class="flex flex-col gap-3 items-center p-3 rounded-lg hover:bg-base-100 text-center">
              <pk-icon [name]="name" [size]="size" />
              <code class="text-xs muted wrap-anywhere">{{name}}</code>
            </div>
        } @empty { <p class="muted">No matching icons.</p> }
      </div>
    `,
  }),
};

export const FileTypes: StoryObj = {
  render: () => ({
    moduleMetadata: { imports: [PkFileIcon] },
    props: {
      kinds: [
        'folder',
        'folder-open',
        'code',
        'config',
        'markdown',
        'image',
        'lock',
        'file',
      ] satisfies PkFileIconKind[],
    },
    template: `<div class="grid grid-cols-2 sm:grid-cols-4 gap-5">
      @for (kind of kinds; track kind) {
        <div class="flex items-center gap-2"><pk-file-icon [kind]="kind" /><code>{{kind}}</code></div>
      }
    </div>`,
  }),
};
