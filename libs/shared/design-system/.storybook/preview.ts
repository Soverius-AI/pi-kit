import { applicationConfig, type Preview } from '@storybook/angular-vite';
import { provideLanguage } from '@pi-kit/i18n';
import '../src/fonts.css';
import './preview.css';
import '../src/omarchy.css';
import '../src/mobile.css';

const themes = [
  { value: 'pi-dark', title: 'Dark' },
  { value: 'pi-light', title: 'Light' },
  { value: 'pi-soverius', title: 'Soverius' },
  { value: 'pi-copilotkit', title: 'CopilotKit' },
  { value: 'pi-omarchy', title: 'Omarchy' },
];

const preview: Preview = {
  initialGlobals: { theme: 'pi-dark' },
  globalTypes: {
    theme: {
      description: 'pi-kit theme',
      toolbar: { title: 'Theme', icon: 'paintbrush', items: themes, dynamicTitle: true },
    },
  },
  parameters: {
    layout: 'fullscreen',
    backgrounds: { disable: true },
  },
  decorators: [
    applicationConfig({ providers: [provideLanguage(() => 'en')] }),
    (story, { globals }) => {
      // Named palettes and the overlay container inherit from the document root.
      const root = document.documentElement;
      const theme = globals['theme'];
      const dark = theme !== 'pi-light' && theme !== 'pi-copilotkit';
      root.dataset['theme'] = theme;
      root.dataset['scheme'] = dark ? 'dark' : 'light';
      root.classList.toggle('dark', dark);
      return story();
    },
  ],
};

export default preview;
