import type { Meta, StoryObj } from '@storybook/angular-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { PkLightbox, PkLightboxService, PkLogo } from '../src';

export default { tags: ['full-page'], title: 'Workflows/Lightbox', component: PkLightbox } satisfies Meta<PkLightbox>;

export const BrandAsset: StoryObj<PkLightbox> = {
  render: () => {
    const lightbox = new PkLightboxService();
    return {
      moduleMetadata: { imports: [PkLogo], providers: [{ provide: PkLightboxService, useValue: lightbox }] },
      props: { lightbox, image: { src: './brand/mark-gold.svg', caption: 'pi-kit · mark-gold.svg' } },
      template: `
        <button class="flex items-center gap-3 p-3 bg-base-100 rounded-card cursor-zoom-in" (click)="lightbox.open(image)">
          <pk-logo tone="gold" [size]="56"/> View mark-gold.svg
        </button>
        <pk-lightbox />`,
    };
  },
};

export const Open: StoryObj<PkLightbox> = {
  ...BrandAsset,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const opener = canvas.getByRole('button', { name: /View mark/ });
    await userEvent.click(opener);
    await waitFor(() => expect(canvas.getByRole('dialog')).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(opener).toHaveFocus());
    await userEvent.click(opener);
    await waitFor(() => expect(canvas.getByRole('dialog')).toBeVisible());
  },
};
