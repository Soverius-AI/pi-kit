import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkFileIcon, PkIcon, PkTip, fileIconKind } from '../src';

export default { title: 'Navigation/Files', tags: ['full-page'] } satisfies Meta;

export const WorkingTree: StoryObj = {
  render: () => ({
    moduleMetadata: { imports: [PkFileIcon, PkIcon, PkTip] },
    props: {
      kind: fileIconKind,
      open: true,
      selected: 'main.ts',
      files: [
        { name: 'main.ts', status: 'M', lease: 'Reviewer' },
        { name: 'navigation.ts', status: 'A' },
        { name: 'legacy.ts', status: 'D' },
        { name: 'tsconfig.json', status: '' },
        { name: '.env', ignored: true, status: '' },
      ],
    },
    template: `
      <section class="max-w-sm" aria-label="Working tree">
        <button type="button" class="pk-node w-full text-left" [attr.aria-expanded]="open" (click)="open = !open">
          <span class="tw"></span><pk-file-icon [kind]="kind('src',true,open)" /><span class="nm">src</span>
        </button>
        @if(open) {
          <div class="pk-nest" role="listbox" aria-label="Files">
            @for(file of files;track file.name) {
              <button type="button" role="option" class="pk-node w-full text-left" [class.gone]="file.status === 'D'"
                [class.ignored]="file.ignored" [attr.aria-selected]="file.name === selected" (click)="selected = file.name">
                <span class="tw"></span><pk-file-icon [kind]="kind(file.name,false)" /><span class="nm">{{file.name}}</span>
                @if(file.lease) {
                  <span class="pk-lease" [pkTip]="file.lease + ' is also working here'"><pk-icon name="agents"/><span class="by">{{file.lease}}</span></span>
                }
                @if(file.status) {<span class="bdg" [class.text-success]="file.status === 'A'" [class.text-error]="file.status === 'D'">{{file.status}}</span>}
              </button>
            }
          </div>
        }
      </section>`,
  }),
};
