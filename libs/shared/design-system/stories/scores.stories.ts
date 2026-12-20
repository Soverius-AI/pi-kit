import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkScoreHistogram, PkScoreMeter } from '../src';

export default { title: 'Review/Scores' } satisfies Meta;

export const Meter: StoryObj<PkScoreMeter> = {
  args: { meat: 62, stale: false, corrected: 2 },
  argTypes: {
    meat: { name: 'Steered share', control: { type: 'range', min: 0, max: 100 } },
    stale: { control: 'boolean' },
    corrected: { control: { type: 'number', min: 0, max: 100 } },
  },
  render: (args) => ({
    moduleMetadata: { imports: [PkScoreMeter] },
    props: args,
    template: `<pk-score-meter [meat]="meat" [vibe]="100-meat" [stale]="stale" [corrected]="corrected"
      [line]="meat + ' of 100 changed lines came from your instructions or edits.' + (stale ? ' The changes have been updated since scoring.' : '')" />`,
  }),
};

export const Histogram: StoryObj<PkScoreHistogram> = {
  args: {
    bins: [0, 1, 1, 3, 4, 5, 6, 3, 2, 1],
    mean: 56,
    scored: 26,
    recent: [
      { threadId: '1', title: 'Keyboard navigation', meat: 62, line: '62 of 100 lines steered' },
      { threadId: '2', title: 'Fix workspace search', meat: 80, line: '8 of 10 lines steered' },
    ],
  },
  argTypes: {
    bins: { control: 'object' },
    mean: { control: 'number' },
    scored: { control: 'number' },
    recent: { control: 'object' },
  },
  render: (args) => ({
    moduleMetadata: { imports: [PkScoreHistogram] },
    props: args,
    template: `<pk-score-histogram [bins]="bins" [mean]="mean" [scored]="scored" [recent]="recent" />`,
  }),
};

export const NoScores: StoryObj<PkScoreHistogram> = {
  ...Histogram,
  args: { bins: Array(10).fill(0), mean: null, scored: 0, recent: [] },
};

export const Stale: StoryObj<PkScoreMeter> = { ...Meter, args: { meat: 48, stale: true, corrected: 1 } };

export const Extremes: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkScoreMeter] },
    template: `
      <div class="grid gap-4">
        <pk-score-meter [meat]="0" [vibe]="100" line="The agent wrote all 18 lines." />
        <pk-score-meter [meat]="100" [vibe]="0" line="You specified all 12 changed lines." />
      </div>`,
  }),
};
