import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkIcon } from '../src';

export default {
  title: 'Feedback/Update toast',
  tags: ['full-page'],
  args: { stage: 'offer' },
  render: (args) => ({
    props: args,
    moduleMetadata: { imports: [PkIcon] },
    template: `
      @if(stage === 'dismissed') {
        <button type="button" class="btn btn-ghost btn-sm pk-update-dot" aria-label="Show available update" (click)="stage = 'offer'">
          <pk-icon name="settings" />Settings
        </button>
      } @else {
        <section role="status" class="alert alert-soft text-sm max-w-sm"
          [class.alert-success]="stage === 'ready'" [class.alert-info]="stage !== 'ready'">
          <div class="pk-update-toast min-w-0">
            @switch(stage) {
              @case('offer') {
                <span class="font-medium">An update is available</span>
                <div class="pk-release-notes"><ul><li>Faster workspace search</li><li>Keyboard shortcuts for tabs</li></ul></div>
                <div class="flex gap-2"><button class="btn btn-primary btn-xs" (click)="stage = 'downloading'">Download</button>
                  <button class="btn btn-ghost btn-xs" (click)="stage = 'dismissed'">Later</button></div>
              }
              @case('downloading') {
                <div class="flex gap-2 items-center">
                  <span class="loading loading-spinner loading-xs"></span><b>Updating pi-kit</b>
                  <button class="btn btn-ghost btn-xs ml-auto" (click)="stage = 'offer'">Cancel</button>
                </div>
                <div class="line">Downloading package 3 of 5…</div>
              }
              @case('ready') {
                <b>Update ready</b><span>Restart pi-kit to finish the update.</span>
                <div><button class="btn btn-ghost btn-xs" (click)="stage = 'dismissed'">Later</button></div>
              }
            }
          </div>
        </section>
      }`,
  }),
} satisfies Meta;

export const Available: StoryObj = {};
export const Downloading: StoryObj = { args: { stage: 'downloading' } };
export const Ready: StoryObj = { args: { stage: 'ready' } };
