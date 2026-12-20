import type { Meta, StoryObj } from '@storybook/angular-vite';
import { expect, userEvent, within } from 'storybook/test';
import { PkActivityRow } from '@pi-kit/design-system';
import {
  hunkId,
  hunksToModel,
  type DiffModel,
  type HunkLabel,
  type HunkLabelEntry,
  type ReviewComment,
} from '@pi-kit/protocol';
import { PkDiffViewer, type SavedComment } from '../src/lib/diff';

const model: DiffModel = {
  path: 'src/labels.ts',
  status: 'M',
  added: 2,
  removed: 1,
  binary: false,
  tooLarge: false,
  hunks: hunksToModel([
    {
      oldStart: 10,
      newStart: 10,
      oldLines: 3,
      newLines: 4,
      lines: [
        ' export function label(name: string) {',
        '-  return name;',
        '+  const title = name.trim();',
        "+  return title || 'Untitled';",
        ' }',
      ],
    },
  ]),
};
const id = hunkId(model.path, 10, 10);
const mark: HunkLabelEntry = {
  id,
  file: model.path,
  header: model.hunks[0].header,
  label: 'specified',
  input: 'first-prompt',
  turn: 1,
  trace: 'Use a default label for blank names.',
  lines: 3,
  by: 'model',
};

export default {
  title: 'Review/Diff',
  component: PkDiffViewer,
  args: { model, mode: 'unified', commentable: true, comments: [], subtitle: 'Edited in turn 8', marks: {} },
  argTypes: { mode: { control: 'inline-radio', options: ['unified', 'split'] } },
  parameters: { controls: { include: ['model', 'mode', 'commentable', 'comments', 'subtitle', 'marks'] } },
  render: (args) => {
    let count = 0;
    return {
      props: {
        ...args,
        upsertComment: (comments: ReviewComment[], comment: SavedComment) => [
          ...comments.filter((c) => c.id !== comment.id),
          { ...comment, file: args.model?.path, id: comment.id ?? 'draft-' + ++count },
        ],
        updateLabel: (hunk: string, label: HunkLabel | null) => ({
          [hunk]: label ? { ...mark, label, was: mark.label, input: 'person', by: 'person' } : mark,
        }),
      },
      template: `
        <pk-diff [model]="model" [mode]="mode" [subtitle]="subtitle" [commentable]="commentable"
          [comments]="comments" [marks]="marks" (relabel)="marks = updateLabel($event.hunk, $event.label)"
          (saveComment)="comments = upsertComment(comments, $event)" (deleteComment)="comments = comments.filter(c => c.id !== $event)">
          <button diffActions type="button" class="btn btn-ghost btn-xs"
            (click)="mode = mode === 'split' ? 'unified' : 'split'">{{mode === 'split' ? 'Unified' : 'Split'}}</button>
        </pk-diff>
        @if (comments.length) {
          <div class="pk-tray mt-3">
            <div class="chips">
              @for (c of comments; track c.id) { <span class="chip">Line {{c.line}}{{c.endLine ? '–' + c.endLine : ''}}</span> }
            </div>
            <button type="button" class="btn btn-sm ml-auto" (click)="comments = []">Clear comments</button>
          </div>
        }`,
    };
  },
} satisfies Meta<PkDiffViewer>;

type Story = StoryObj<PkDiffViewer>;
export const Unified: Story = {};
export const Split: Story = { args: { mode: 'split' } };
export const RangeComment: Story = {
  args: {
    comments: [
      {
        file: model.path,
        id: 'review',
        side: 'new',
        line: 11,
        endLine: 12,
        snippet: "  const title = name.trim();\n  return title || 'Untitled';",
        text: 'Can we use the translated default title here?',
      },
    ],
  },
};
export const EditingComment: Story = {
  ...RangeComment,
  tags: ['full-page'],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const edit = () => canvas.findByRole('button', { name: 'Edit' });
    await userEvent.click(await edit());
    const field = await canvas.findByRole('textbox', { name: 'Comment' });
    await userEvent.clear(field);
    await userEvent.type(field, 'Use the translated title.');
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await expect(await canvas.findByText('Use the translated title.')).toBeVisible();
    await userEvent.click(await edit());
    await expect(await canvas.findByRole('textbox', { name: 'Comment' })).toHaveValue('Use the translated title.');
  },
};
export const LabeledHunk: Story = { args: { marks: { [id]: mark } } };
export const BinaryFile: Story = {
  args: {
    model: {
      ...model,
      path: 'assets/mark.png',
      added: 0,
      removed: 0,
      binary: true,
      hunks: [],
      note: 'Binary file changed.',
    },
    commentable: false,
  },
};
export const InTranscript: Story = {
  tags: ['full-page'],
  render: (args) => ({
    props: { model: args.model, expanded: true },
    moduleMetadata: { imports: [PkActivityRow] },
    template: `<div class="pk-activity">
      <pk-activity-row tool="edit" [target]="model.path" [expandable]="true" [(expanded)]="expanded">
        <span stat>+2 −1</span>
        @if(expanded){<pk-diff [model]="model" [compact]="true" />}
      </pk-activity-row>
    </div>`,
  }),
};
export const TooLarge: Story = {
  args: {
    model: { ...model, path: 'generated/index.ts', added: 18324, removed: 14695, tooLarge: true, hunks: [] },
    commentable: false,
  },
};
export const EmptyFile: Story = {
  args: { model: { ...model, path: 'src/index.ts', status: 'A', added: 0, removed: 0, hunks: [] }, commentable: false },
};
