import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkSkillDraftCard } from '../src';

export default {
  title: 'Review/Skill draft',
  component: PkSkillDraftCard,
  args: { name: 'Check keyboard navigation', lead: 'New skill from this thread', note: 'Verified' },
  argTypes: { name: { control: 'text' }, lead: { control: 'text' }, note: { control: 'text' } },
  render: (args) => ({
    props: { ...args, visible: true, open: false },
    template: `
      @if(visible) {
        <pk-skill-draft-card [lead]="lead" [name]="name" [note]="note" (read)="open = true" (dismiss)="visible = false; open = false" />
        @if(open) {
          <div class="mt-4 prose">
            <h3>{{name}}</h3>
            <p>Tab to the switcher. Use both arrow keys and check that disabled entries are skipped.</p>
            <button class="btn btn-sm mt-4" (click)="open = false">Close draft</button>
          </div>
        }
      } @else { <button class="btn btn-sm" (click)="visible = true">Show draft</button> }`,
  }),
} satisfies Meta<PkSkillDraftCard>;

export const Verified: StoryObj<PkSkillDraftCard> = {};
export const Pending: StoryObj<PkSkillDraftCard> = { args: { note: 'Verifying…' } };

export const Unverified: StoryObj<PkSkillDraftCard> = { args: { note: '' } };
