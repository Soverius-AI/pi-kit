import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PK_ICON_NAMES, PkIconButton, PkRemoveTrigger, PkTip, PkViewportMenu } from '../src';

export default { title: 'Controls/Buttons and tooltips' } satisfies Meta;

export const IconButton: StoryObj<PkIconButton> = {
  args: { icon: 'pin', label: 'Pin thread', shape: 'square', active: false, disabled: false },
  argTypes: {
    icon: { control: 'select', options: PK_ICON_NAMES },
    shape: { control: 'inline-radio', options: ['square', 'circle'] },
    disabled: { control: 'boolean' },
    active: { control: 'boolean' },
  },
  render: (args) => ({
    moduleMetadata: { imports: [PkIconButton] },
    props: args,
    template: `
      <div class="flex items-center gap-3">
        <pk-icon-button [label]="label" [shape]="shape" [active]="active" [disabled]="disabled" [icon]="icon"
          (click)="!disabled && (active = !active)" />
        <span class="t-sm muted">{{active ? 'Active' : 'Inactive'}}</span>
      </div>`,
  }),
};

export const Tooltip: StoryObj = {
  args: { tip: 'Show archived threads', delay: 400 },
  render: (args) => ({
    moduleMetadata: { imports: [PkTip] },
    props: { ...args, show: false },
    template: `
      <div class="flex flex-wrap gap-3 my-10">
        <button class="btn btn-sm" [pkTip]="tip" [pkTipDelay]="delay" (click)="show = !show" [attr.aria-expanded]="show">Archive</button>
        <span pkTip="Select a thread to restore" tabindex="0"><button class="btn btn-sm" disabled>Restore</button></span>
      </div>
      @if (show) { <p class="muted">No archived threads.</p> }`,
  }),
};

export const DestructiveActions: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkRemoveTrigger, PkViewportMenu] },
    props: { removed: false, pinned: false },
    template: `
      @if (!removed) {
        <div class="flex items-center gap-2">
          <span>Release notes {{pinned ? '· Pinned' : ''}}</span>
          <details class="dropdown" pkViewportMenu>
            <summary class="btn btn-ghost btn-sm">More</summary>
            <ul class="dropdown-content menu rounded-lg bg-base-100 shadow-float w-44">
              <li><button (click)="pinned = !pinned">{{pinned ? 'Unpin' : 'Pin'}}</button></li>
              <li><button class="pk-danger-item" (click)="removed = true">Remove</button></li>
            </ul>
          </details>
          <pk-remove-trigger label="Remove release notes" (pressed)="removed = true" />
        </div>
      } @else {
        <button class="btn btn-sm" (click)="removed = false">Undo removal</button>
      }`,
  }),
};

export const ButtonStates: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    props: { choice: '' },
    template: `
      <div class="grid gap-4">
        @for(disabled of [false, true]; track disabled) {
          <div class="flex flex-wrap gap-2">
            <button class="btn btn-sm btn-primary" [disabled]="disabled" (click)="choice = 'Save'">Save</button>
            <button class="btn btn-sm" [disabled]="disabled" (click)="choice = 'Edit'">Edit</button>
            <button class="btn btn-sm btn-ghost" [disabled]="disabled" (click)="choice = 'Cancel'">Cancel</button>
            <button class="btn btn-sm btn-error" [disabled]="disabled" (click)="choice = 'Remove'">Remove</button>
          </div>
        }
        <div class="flex flex-wrap gap-2">
          <button class="btn btn-sm btn-primary" disabled aria-busy="true"><span class="loading loading-spinner loading-xs"></span>Saving…</button>
          <button class="btn btn-sm btn-active" aria-pressed="true" (click)="choice = 'Preview'">Preview</button>
        </div>
        <output class="t-xs muted">{{choice}}</output>
      </div>`,
  }),
};

export const IconStates: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkIconButton] },
    props: { pinned: true, expanded: false },
    template: `
      <div class="flex gap-2 items-center">
        <pk-icon-button icon="pin" [active]="pinned" [label]="pinned ? 'Unpin thread' : 'Pin thread'" (click)="pinned = !pinned" />
        <pk-icon-button icon="archive" label="Archive thread" [disabled]="true" />
        <pk-icon-button icon="files" shape="circle" label="Files" [expanded]="expanded" [active]="expanded"
          [tip]="expanded ? 'Hide files' : 'Show files'" (click)="expanded = !expanded" />
      </div>
      @if(expanded) { <p class="mono mt-3">README.md</p> }`,
  }),
};

export const TooltipPlacement: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkTip] },
    props: { selected: '' },
    template: `
      <div class="story-full min-h-dvh p-2 flex flex-col justify-between">
        <div class="flex justify-between">
          <button type="button" class="btn btn-ghost btn-sm" pkTip="Show the project sidebar" [pkTipDelay]="0" (click)="selected = 'Projects'">Projects</button>
          <button type="button" class="btn btn-ghost btn-sm" pkTip="Show the settings panel" [pkTipDelay]="0" (click)="selected = 'Settings'">Settings</button>
        </div>
        <output class="text-center muted text-sm">{{selected || 'Hover or focus a button to see how its tooltip fits the viewport.'}}</output>
        <div class="flex justify-center">
          <button type="button" class="btn btn-sm" pkTip="Jump to the latest message" [pkTipDelay]="0" (click)="selected = 'Latest message'">Latest</button>
        </div>
      </div>`,
  }),
};
