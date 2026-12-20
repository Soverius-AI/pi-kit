import type { Meta, StoryObj } from '@storybook/angular-vite';
import { expect, userEvent, within } from 'storybook/test';
import { PkBreadcrumbStrip, PkOutcomeBadge } from '@pi-kit/design-system';
import { PkContextMenu } from '../src/lib/menu/context-menu';

export default {
  title: 'Navigation/Context menu',
  component: PkContextMenu,
  tags: ['full-page'],
  args: {
    items: [
      { id: 'open', label: 'Open review', hint: 'Enter' },
      { id: 'branch', label: 'Edit branch', disabled: true },
      { id: 'fork', label: 'Fork thread' },
      { id: 'archive', label: 'Archive thread', danger: true, separatorBefore: true },
    ],
  },
  render: (args) => ({
    props: { ...args, open: false, chosen: '', x: 0, y: 0 },
    moduleMetadata: { imports: [PkBreadcrumbStrip, PkOutcomeBadge] },
    template: `
      <div #host class="max-w-sm" (contextmenu)="$event.preventDefault(); x = $event.clientX; y = $event.clientY; open = true">
        <pk-breadcrumb-strip [crumbs]="[{label:'pi-kit'}, {label:'Review navigation'}]">
          <pk-outcome-badge crumbEnd kind="merged" title="Merged into main, 2 h ago"
            (pressed)="x = $event.currentTarget.getBoundingClientRect().left; y = $event.currentTarget.getBoundingClientRect().bottom + 4; open = true" />
        </pk-breadcrumb-strip>
        @if (open) {
          <pk-context-menu label="Outcome actions" [items]="items"
            [x]="x" [y]="y"
            (dismissed)="open = false; host.querySelector('.pk-outcome').focus()" (chosen)="chosen = $event; open = false; host.querySelector('.pk-outcome').focus()" />
        }
        <output class="block t-xs muted mt-3">{{chosen ? 'Selected ' + chosen : 'Open the merge badge for actions.'}}</output>
      </div>`,
  }),
} satisfies Meta<PkContextMenu>;

export const OutcomeActions: StoryObj<PkContextMenu> = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /Merged into main/ }));
    await expect(await canvas.findByRole('menu')).toBeVisible();
  },
};
