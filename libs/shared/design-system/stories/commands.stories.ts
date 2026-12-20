import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkComposerWell, PkCommandMenu, PkSafeOverlay, type PkMenuGroup } from '../src';

const groups: PkMenuGroup[] = [
  {
    title: 'Threads',
    items: [
      { id: 'new', name: '/new', description: 'Start a thread' },
      { id: 'fork', name: '/fork', description: 'Branch from this turn' },
    ],
  },
  {
    title: 'Skills',
    items: [
      { id: 'review', name: '/review', description: 'Review changes', badge: 'Project' },
      { id: 'docs', name: '/docs', description: 'Update documentation', badge: 'Personal' },
    ],
  },
];

export default {
  title: 'Navigation/Command menu',
  component: PkCommandMenu,
  args: { groups, head: 'Commands', inline: true },
  parameters: { controls: { include: ['groups', 'head', 'inline', 'empty'] } },
  argTypes: { head: { control: 'text' } },
  render: (args) => {
    const options = (args.groups ?? []).flatMap((group) => group.items).filter((item) => !item.disabled);
    return {
      moduleMetadata: { imports: [PkSafeOverlay, PkComposerWell] },
      props: {
        ...args,
        options,
        selected: 0,
        picked: '',
        index: (id: string) => options.findIndex((item) => item.id === id),
      },
      template: `
      <div class="max-w-lg relative" [class]="inline ? 'bg-base-100 rounded-card overflow-hidden' : 'mt-72'"
        tabindex="0" role="combobox" aria-label="Commands" aria-expanded="true"
        aria-controls="commands" [attr.aria-activedescendant]="options[selected] ? 'pk-opt-' + options[selected].id : null"
        (keydown.arrowdown)="$event.preventDefault(); options.length && (selected = (selected + 1) % options.length)"
        (keydown.arrowup)="$event.preventDefault(); options.length && (selected = (selected + options.length - 1) % options.length)"
        (keydown.enter)="options[selected] && (picked = options[selected].name)">
        <pk-command-menu pkSafeOverlay id="commands" [inline]="inline" [empty]="empty" [head]="head" [groups]="groups" label="Commands"
          [selectedId]="options[selected] ? options[selected].id : undefined"
          (hover)="!$event.disabled && (selected = index($event.id))" (pick)="!$event.disabled && (picked = $event.name)" />
        @if(!inline) {
          <pk-composer-well><div class="px-4 py-3 mono">{{picked || '/'}}</div></pk-composer-well>
        }
      </div>
      @if(inline) { <output class="block mono mt-3">{{picked}}</output> }`,
    };
  },
} satisfies Meta<PkCommandMenu>;

export const Palette: StoryObj<PkCommandMenu> = {};
export const Empty: StoryObj<PkCommandMenu> = { args: { groups: [], head: 'Commands matching /deploy' } };

export const ComposerPopover: StoryObj<PkCommandMenu> = {
  args: {
    inline: false,
    groups: [
      {
        title: '',
        items: [
          { id: 'new', name: '/new', description: 'Start a thread' },
          {
            id: 'fork',
            name: '/fork',
            description: 'Branch from this turn',
            disabled: true,
            title: 'Send a message first',
          },
          {
            id: 'review',
            name: '/review',
            description: 'Review changes',
            badge: 'Project',
            badgeClass: 'badge-info badge-outline',
          },
        ],
      },
    ],
  },
};
