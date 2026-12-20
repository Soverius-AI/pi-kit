import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkComposerWell, PkIcon } from '@pi-kit/design-system';
import { DeliverChip } from '../src/lib/deliver-chip';
import { SkillChip } from '../src/lib/skill-chip';

export default { title: 'Conversation/Chips', tags: ['full-page'] } satisfies Meta;

export const SkillsAndPrompts: StoryObj = {
  render: () => ({
    moduleMetadata: { imports: [SkillChip, PkComposerWell] },
    props: { pinned: true, promptPinned: false, skill: true, prompt: true },
    template: `
      <pk-composer-well>
        <div class="pk-chip-strip" [class.empty]="!skill && !prompt">
          @if(skill) {
            <pk-skill-chip name="review" scope="project" [pinned]="pinned" (togglePin)="pinned = !pinned" (remove)="skill = false" />
          }
          @if(prompt) {
            <pk-skill-chip kind="prompt" name="check-types" scope="user" [pinned]="promptPinned" (togglePin)="promptPinned = !promptPinned" (remove)="prompt = false" />
          }
        </div>
        <textarea rows="2" placeholder="Ask pi to change something" aria-label="Message pi"></textarea>
      </pk-composer-well>
      @if(!skill || !prompt) {<button class="btn btn-sm mt-3" (click)="skill = true; prompt = true">Restore chips</button>}`,
  }),
};

export const InTranscript: StoryObj = {
  render: () => ({
    moduleMetadata: { imports: [SkillChip] },
    template: `<div class="pk-user">
      <div class="pk-skill-chips">
        <pk-skill-chip name="review" scope="project" [readonly]="true" [pinned]="true" />
        <pk-skill-chip kind="prompt" name="check-types" [readonly]="true" />
      </div>
      Review the updated tab order.
    </div>`,
  }),
};

export const Delivery: StoryObj = {
  render: () => ({
    moduleMetadata: { imports: [DeliverChip, PkComposerWell, PkIcon] },
    props: { mode: 'steer', running: true },
    template: `<div class="mt-44">
      <pk-composer-well>
        <textarea rows="2" aria-label="Follow-up">Check the keyboard shortcuts too.</textarea>
        <div class="pk-toolbar">
          @if(running) {<pk-deliver-chip [mode]="mode" (pick)="mode = $event" />}
          <div class="grow"></div>
          <button type="button" class="pk-send" [class.stop]="running" [attr.aria-label]="running ? 'Stop' : 'Send'" (click)="running = !running">
            <pk-icon [name]="running ? 'stop' : 'arrow-up'" />
          </button>
        </div>
      </pk-composer-well>
    </div>`,
  }),
};
