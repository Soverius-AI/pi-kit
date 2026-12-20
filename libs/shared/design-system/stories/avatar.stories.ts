import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkAvatar } from '../src';

export default {
  title: 'Identity/Avatar',
  component: PkAvatar,
  argTypes: {
    kind: { control: 'inline-radio', options: ['person', 'agent'] },
    participant: { control: 'radio', options: ['lead', 'worker', 'consultant'] },
    name: { control: 'text' },
  },
  args: { name: 'Atlas', kind: 'agent', participant: 'lead' },
  render: (args) => ({
    props: args,
    template: `
    <div class="flex items-center gap-2">
      <pk-avatar [name]="name" [kind]="kind" [participant]="participant" [look]="look" [label]="label" />
      <span>{{label || name}}</span>
    </div>`,
  }),
} satisfies Meta<PkAvatar>;
export const Lead: StoryObj<PkAvatar> = {};
export const Worker: StoryObj<PkAvatar> = {
  args: { name: 'Scout', participant: 'worker', look: { icon: 'drone', color: 3 } },
};
export const Person: StoryObj<PkAvatar> = { args: { name: 'Alex Rivera', kind: 'person', participant: undefined } };

export const Consultant: StoryObj<PkAvatar> = {
  args: {
    name: 'pi-kit Sage',
    participant: 'consultant',
    look: { icon: 'neko', color: 6 },
    label: 'Sage · Consultant',
  },
};
export const Fallback: StoryObj<PkAvatar> = {
  args: { name: '—', kind: 'person', participant: undefined, label: 'Unknown participant' },
};

export const Agent: StoryObj<PkAvatar> = { args: { participant: undefined } };

export const Hues: StoryObj<PkAvatar> = {
  tags: ['full-page'],
  render: () => ({
    props: {
      names: ['Sage', 'Mira', 'Arlo', 'Cleo', 'Zoe'],
      hue: PkAvatar.hueOf,
    },
    template: `
      <div class="flex flex-wrap gap-6">
        @for(name of names;track name) {
          <div class="grid justify-items-center gap-2"><pk-avatar kind="person" [name]="name"/>{{name}}<code class="muted t-xs">{{hue(name)}}</code></div>
        }
      </div>`,
  }),
};
