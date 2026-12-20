import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkEmptyState, PkPixelField } from '../src';

export default {
  title: 'Identity/Pixel field',
  component: PkPixelField,
  globals: { theme: 'pi-omarchy' },
  args: { suspended: false },
  argTypes: { suspended: { control: 'boolean' } },
  render: (args) => ({
    props: args,
    moduleMetadata: { imports: [PkEmptyState] },
    template: `
      <div class="story-full relative isolate grid place-items-center min-h-dvh p-4">
        <pk-pixel-field [suspended]="suspended" />
        <pk-empty-state class="bg-base-200 rounded-card p-5" heading="Start a thread" text="Ask a question or describe a change." />
      </div>`,
  }),
} satisfies Meta<PkPixelField>;
export const Omarchy: StoryObj<PkPixelField> = {};

export const Suspended: StoryObj<PkPixelField> = { args: { suspended: true } };
