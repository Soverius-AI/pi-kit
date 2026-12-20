import type { Meta, StoryObj } from '@storybook/angular-vite';

export default { title: 'Foundations/Dimensions', tags: ['full-page'] } satisfies Meta;

export const Layout: StoryObj = {
  render: () => ({
    props: {
      dimensions: [
        '--pk-inset',
        '--pk-gutter',
        '--pk-status',
        '--pk-header',
        '--pk-rail',
        '--pk-threads',
        '--pk-ctl-w',
        '--pk-panel',
      ],
      radii: ['--radius-field', '--radius-box', '--pk-radius-sheet', '--radius-selector'],
      value: (token: string) => getComputedStyle(document.documentElement).getPropertyValue(token).trim(),
    },
    template: `
      <h1 class="t-xl mb-2">Layout dimensions</h1>
      <p class="muted mb-4">Root values before shell and panel overrides. Bars stop at the edge of the preview.</p>
      @for(token of dimensions; track token) {
        <div class="grid grid-cols-[116px_50px_minmax(0,1fr)] gap-3 items-center py-2">
          <code>{{token}}</code>
          <span class="t-xs muted">{{value(token)}}</span>
          <div class="h-3 bg-primary max-w-full" [style.width]="'var(' + token + ')'"></div>
        </div>
      }
      <h2 class="t-lg mt-8 mb-4">Corner radii</h2>
      <div class="grid gap-3 grid-cols-2 md:grid-cols-4">
        @for(token of radii; track token) {
          <div>
            <div class="h-16 border border-base-300 bg-base-100 mb-2" [style.border-radius]="'var(' + token + ')'"></div>
            <code class="block text-xs wrap-anywhere">{{token}}</code>
            <span class="muted t-xs">{{value(token)}}</span>
          </div>
        }
      </div>`,
  }),
};
