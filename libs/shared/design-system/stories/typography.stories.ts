import type { Meta, StoryObj } from '@storybook/angular-vite';

export default { title: 'Foundations/Typography' } satisfies Meta;

export const Scale: StoryObj = {
  args: { sample: 'Review changes in the workspace' },
  argTypes: { sample: { control: 'text' } },
  render: (args) => ({
    props: {
      ...args,
      styles: [
        ['t-xl', '22 / 28'],
        ['t-lg', '17 / 24'],
        ['prose', '15 / 24'],
        ['text-base', '14 / 22'],
        ['t-sm', '13 / 18'],
        ['t-xs', '12 / 16'],
        ['mono', '13 / 20'],
      ],
      family: (name: string) =>
        getComputedStyle(document.documentElement)
          .getPropertyValue('--pk-font-' + name)
          .split(',')[0]
          .replace(/['"]/g, ''),
    },
    template: `
      <h1 class="t-xl">Typography</h1>
      <p class="muted mt-2 mb-6">{{family('sans')}} for the interface and <code>{{family('mono')}}</code> for code.</p>
      @for (style of styles; track style[0]) {
        <div class="flex items-center gap-4 border-t border-base-300 py-4">
          <div class="w-24 shrink-0"><code>.{{style[0]}}</code><div class="t-xs muted">{{style[1]}} px</div></div>
          <div [class]="style[0]">{{sample}}</div>
        </div>
      }
    `,
  }),
};
