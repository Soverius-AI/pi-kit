import type { Meta, StoryObj } from '@storybook/angular-vite';
import { CopilotKitStyles } from '@copilotkit/angular';
import { ChatComposerFrame } from '../src/lib/composer/composer-frame';

export default {
  title: 'Conversation/Attachments',
  component: ChatComposerFrame,
  parameters: { controls: { include: ['attachments', 'branchLabel', 'branchHint'] } },
  args: {
    attachments: [
      {
        id: 'image',
        type: 'image',
        filename: 'mark-gold.svg',
        source: { type: 'url', value: './brand/mark-gold.svg', mimeType: 'image/svg+xml' },
        status: 'ready',
      },
      {
        id: 'file',
        type: 'document',
        filename: 'src/navigation.ts',
        source: { type: 'url', value: 'src/navigation.ts', mimeType: 'text/plain' },
        status: 'ready',
      },
    ],
  },
  render: (args) => ({
    // The queue already mounts an image preview. The shell's lightbox has its own story.
    moduleMetadata: { imports: [CopilotKitStyles] },
    props: { ...args, original: args.attachments },
    template: `
      <copilot-kit-styles />
      <pk-chat-composer-frame [attachments]="attachments" [branchLabel]="branchLabel" [branchHint]="branchHint"
        cancelBranchLabel="Cancel branch" cancelBranchTitle="Cancel branch" (cancelBranch)="branchLabel = ''"
        (removeAttachment)="attachments = attachments.filter(a => a.id !== $event)">
        <textarea rows="2" aria-label="Message pi">Use the gold mark in the project switcher.</textarea>
      </pk-chat-composer-frame>
      @if (attachments.length < original.length) {
        <button class="btn btn-sm mt-4" (click)="attachments = original">Restore attachments</button>
      }`,
  }),
} satisfies Meta<ChatComposerFrame>;

export const ImageAndFile: StoryObj<ChatComposerFrame> = {};
export const Branch: StoryObj<ChatComposerFrame> = {
  args: { branchLabel: 'Branch from turn 8', branchHint: 'The original thread stays intact.' },
};

export const Uploading: StoryObj<ChatComposerFrame> = {
  args: {
    attachments: [
      {
        id: 'upload',
        type: 'image',
        filename: 'mark-gold.svg',
        source: { type: 'url', value: './brand/mark-gold.svg', mimeType: 'image/svg+xml' },
        status: 'uploading',
      },
    ],
  },
};
