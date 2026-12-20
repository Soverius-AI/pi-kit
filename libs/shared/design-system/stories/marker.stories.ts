import type { Meta, StoryObj } from '@storybook/angular-vite';
import { moduleMetadata } from '@storybook/angular-vite';
import { PkMarker, PkTurn } from '../src';

const meta = {
  title: 'Conversation/Marker',
  tags: ['full-page'],
  component: PkMarker,
  decorators: [moduleMetadata({ imports: [PkMarker] })],
} satisfies Meta<PkMarker>;

export default meta;
type Story = StoryObj<PkMarker>;

export const Compaction: Story = {
  render: () => ({ template: `<pk-marker>Context compacted · 48k tokens summarised</pk-marker>` }),
};

export const BranchSwitch: Story = {
  render: () => ({ template: `<pk-marker>Switched to the branch from turn 4</pk-marker>` }),
};

export const BetweenTurns: Story = {
  decorators: [moduleMetadata({ imports: [PkTurn] })],
  render: () => ({
    template: `
      <div>
        <pk-turn>
          <div class="prose"><p>The room playbook now saves on blur and the editor spec passes.</p></div>
        </pk-turn>
        <pk-marker class="my-4">Context compacted</pk-marker>
        <pk-turn [role]="'user'">
          <div class="pk-user">Next, make the room lead reuse the assistant thread instead of creating a new one.</div>
        </pk-turn>
      </div>`,
  }),
};
