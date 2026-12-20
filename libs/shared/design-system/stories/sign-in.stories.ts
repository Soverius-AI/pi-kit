import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkIcon } from '../src';

export default { title: 'Workflows/Sign in', tags: ['full-page'] } satisfies Meta;

export const TeamAccess: StoryObj = {
  render: () => ({
    moduleMetadata: { imports: [PkIcon] },
    props: { pending: false },
    template: `
      <main class="story-full pk-auth-surface pk-auth-stage min-h-dvh">
        <div class="pk-auth-frame">
          <header class="pk-auth-brand"><img src="./brand/mark-gold.svg" width="32" height="32" alt="" />pi-kit</header>
          <section class="pk-auth-card grid gap-4">
            <h1 class="pk-auth-title">Team access</h1>
            <p>Sign in to connect to your team’s computers and shared rooms.</p>
            <button type="button" class="btn btn-primary pk-auth-primary" [disabled]="pending" (click)="pending = true">
              @if(pending) {<span class="loading loading-spinner loading-sm"></span>Waiting for sign-in…}
              @else {Sign in <pk-icon name="arrow-right" />}
            </button>
            @if(pending) {<button class="btn btn-ghost" (click)="pending = false">Cancel</button>}
          </section>
        </div>
      </main>`,
  }),
};
