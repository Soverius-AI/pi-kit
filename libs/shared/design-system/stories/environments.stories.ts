import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PK_ENV_ICONS, PkEnvGlyph, PkEnvLookPicker, type PkEnvLookOption } from '../src';

export default { title: 'Identity/Environments' } satisfies Meta;

export const Glyphs: StoryObj = {
  args: { size: 56 },
  argTypes: { size: { control: 'inline-radio', options: [14, 22, 56] } },
  render: (args) => ({
    moduleMetadata: { imports: [PkEnvGlyph] },
    props: { ...args, icons: PK_ENV_ICONS },
    template: `<div class="flex flex-wrap gap-6">
      @for(icon of icons;track icon){
        <div class="grid justify-items-center gap-2">
          <pk-env-glyph [look]="{icon:icon,color:$index+1}" [size]="size"/>
          <code class="t-xs muted">{{icon}}</code>
        </div>
      }
    </div>`,
  }),
};

function picker(editing = '', { duplicate = false, single = false } = {}): StoryObj {
  return {
    tags: ['full-page'],
    render: () => ({
      moduleMetadata: { imports: [PkEnvGlyph, PkEnvLookPicker] },
      props: {
        editing,
        environments: (
          [
            { id: 'desktop', name: 'Studio Mac', look: { icon: 'neko', color: 1 }, editable: true, online: true },
            {
              id: 'build',
              name: 'Build server',
              look: duplicate ? { icon: 'neko', color: 1 } : { icon: 'runner', color: 4 },
              editable: true,
              online: true,
            },
            { id: 'lab', name: 'Shared laptop', look: { icon: 'drone', color: 7 }, editable: false, online: false },
          ] satisfies PkEnvLookOption[]
        ).slice(0, single ? 1 : undefined),
      },
      template: `
      <div class="flex gap-2 flex-wrap">
        @for(env of environments; track env.id) {
          <button class="btn" (click)="editing = env.id"><pk-env-glyph [look]="env.look" [size]="22" /> {{env.name}}</button>
        }
      </div>
      @if(editing) {
        <pk-env-look-picker [environments]="environments" [selected]="editing" (closed)="editing = ''"
          (saved)="environments.find(env => env.id === $event.id).look = $event.look; editing = ''" />
      }`,
    }),
  };
}

export const AppearancePicker = picker();
export const SingleMachine = picker('desktop', { single: true });
export const DuplicateLook = picker('build', { duplicate: true });
export const ReadOnly = picker('lab');
