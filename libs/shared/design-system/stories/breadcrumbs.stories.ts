import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkBreadcrumbStrip } from '../src';

export default {
  title: 'Navigation/Breadcrumbs',
  component: PkBreadcrumbStrip,
  args: {
    crumbs: [
      { label: 'pi-kit' },
      { label: 'fix/project-switcher', icon: 'branch' },
      { label: 'Turn 12', tone: 'info' },
      { label: 'Keyboard navigation' },
    ],
  },
  argTypes: { crumbs: { control: 'object' } },
  render: (args) => ({
    props: args,
    template: `<pk-breadcrumb-strip [crumbs]="crumbs">Last edited 5 min ago</pk-breadcrumb-strip>`,
  }),
} satisfies Meta<PkBreadcrumbStrip>;

export const Fork: StoryObj<PkBreadcrumbStrip> = {};
export const Local: StoryObj<PkBreadcrumbStrip> = {
  args: { crumbs: [{ label: 'pi-kit' }, { label: 'Release notes' }] },
};

export const LongPath: StoryObj<PkBreadcrumbStrip> = {
  args: {
    crumbs: [
      { label: 'pi-kit' },
      { label: 'feature/preserve-keyboard-focus-on-project-switch', icon: 'branch' },
      { label: 'Turn 24', tone: 'info', title: 'Forked from the original review' },
      { label: 'Restore the last focused thread after switching workspaces' },
    ],
  },
  render: (args) => ({
    props: { ...args, pinned: false },
    template: `<pk-breadcrumb-strip [crumbs]="crumbs">Last edited 5 min ago
      <button crumbEnd class="btn btn-xs btn-ghost" [attr.aria-pressed]="pinned" (click)="pinned = !pinned">{{pinned ? 'Unpin' : 'Pin'}}</button>
    </pk-breadcrumb-strip>`,
  }),
};
