import { addons } from 'storybook/manager-api';
import { create } from 'storybook/theming/create';

addons.setConfig({
  layoutCustomisations: {
    showPanel: (state, visible) => (state.index?.[state.storyId]?.tags?.includes('full-page') ? false : visible),
  },
  theme: create({
    base: 'dark',
    brandTitle: 'pi-kit design system',
    brandImage: './brand/wordmark.svg',
    brandUrl: './',
    brandTarget: '_self',
    colorSecondary: '#e9b44c',
    appBg: '#141414',
    appContentBg: '#1f1f1f',
    barBg: '#1f1f1f',
  }),
});
