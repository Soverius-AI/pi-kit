import type { Meta, StoryObj } from '@storybook/angular-vite';

export default { tags: ['full-page'], title: 'Foundations/Colors' } satisfies Meta;

const groups = [
  {
    title: 'Surfaces and text',
    tokens: [
      'base-100',
      'base-200',
      'base-300',
      'base-content',
      'neutral',
      'neutral-content',
      'pk-muted',
      'pk-sunken',
      'pk-hair',
      'pk-tint',
      'pk-outline',
      'pk-raised',
    ],
  },
  { title: 'Actions and feedback', tokens: ['primary', 'secondary', 'accent', 'info', 'success', 'warning', 'error'] },
  { title: 'Environment identity', tokens: Array.from({ length: 9 }, (_, i) => 'pk-identity-' + (i + 1)) },
];

export const Palette: StoryObj = {
  render: () => ({
    props: {
      groups,
      token: (name: string) => (name.startsWith('pk-') ? '--' + name : '--color-' + name),
      value: (token: string) => getComputedStyle(document.documentElement).getPropertyValue(token).trim(),
    },
    template: `
      <h1 class="t-xl">Theme colors</h1>
      @for(group of groups; track group.title) {
        <section class="mt-6">
          <h2 class="t-lg mb-3">{{group.title}}</h2>
          <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-4">
            @for(name of group.tokens; track name) {
              <div class="min-w-0">
                <div class="h-14 rounded-lg border border-base-content/10 grid place-items-center mb-1"
                  [style.background]="'var(' + token(name) + ')'">
                  @if (group.title === 'Actions and feedback') {
                    <span class="font-medium" [style.color]="'var(' + token(name) + '-content)'">Aa</span>
                  }
                </div>
                <code class="block text-xs wrap-anywhere">{{token(name)}}</code>
                <span class="block t-xs muted wrap-anywhere">{{value(token(name))}}</span>
              </div>
            }
          </div>
        </section>
      }
    `,
  }),
};
