import type { Meta, StoryObj } from '@storybook/angular-vite';
import { fn } from 'storybook/test';
import { PkGraphRow, type PkGraphRowData } from '../src';

const ALL = { go: true, edit: true, fork: true, label: true, more: true };
const NONE = { go: false, edit: false, fork: false, label: false, more: false };

const turn = (
  number: string,
  title: string,
  node: Partial<PkGraphRowData['node']> = {},
  rest: Partial<PkGraphRowData> = {},
): PkGraphRowData => ({
  type: 'row',
  node: {
    kind: 'turn',
    lane: 0,
    through: [],
    forks: [],
    up: true,
    down: true,
    onActivePath: true,
    isLeaf: false,
    ...node,
  },
  side: false,
  number,
  title,
  titleParts: [{ text: title, hit: false }],
  tools: [],
  tail: '',
  time: '',
  dim: false,
  current: false,
  actions: ALL,
  ...rest,
});

const SESSION: PkGraphRowData[] = [
  turn(
    '1',
    'Scaffold the design system library',
    { kind: 'root', up: false },
    { tools: [{ name: 'bash', target: 'nx g @nx/angular:lib design-system' }], tail: '3.1k', time: '3 h ago' },
  ),
  turn(
    '2',
    'Add a session graph to the sidebar',
    { forks: [1], contextPct: 27 },
    {
      label: 'graph',
      tools: [
        { name: 'edit', target: 'graph-row.ts' },
        { name: 'edit', target: 'graph-geometry.ts' },
      ],
      tail: '9.8k',
      time: '2 h ago',
    },
  ),
  {
    type: 'group',
    node: {
      kind: 'group',
      lane: 1,
      through: [0],
      forks: [],
      up: true,
      down: false,
      onActivePath: false,
      isLeaf: false,
      dashed: true,
    },
    side: true,
    number: '',
    title: 'Try a canvas renderer instead',
    titleParts: [{ text: 'Try a canvas renderer instead', hit: false }],
    chevron: '▸',
    summary: '3 turns folded, the spike was dropped for inline SVG',
    tools: [],
    tail: '',
    time: '1 h ago',
    dim: true,
    current: false,
    actions: { ...ALL, edit: false, label: false },
  },
  {
    type: 'band',
    node: {
      kind: 'compaction',
      lane: 0,
      through: [],
      forks: [],
      up: true,
      down: true,
      onActivePath: true,
      isLeaf: false,
    },
    side: false,
    number: '',
    title: 'Context compacted to 6k tokens',
    titleParts: [],
    tools: [],
    tail: '',
    time: '',
    dim: false,
    current: false,
    actions: NONE,
  },
  turn(
    '5',
    'Wire keyboard selection into the list',
    { contextPct: 52 },
    {
      titleParts: [
        { text: 'Wire ', hit: false },
        { text: 'keyboard', hit: true },
        { text: ' selection into the list', hit: false },
      ],
      tools: [
        { name: 'edit', target: 'graph-row.ts' },
        { name: 'bash', target: 'nx test shared-design-system' },
      ],
      tail: '14.2k',
      time: '52 min ago',
    },
  ),
  turn(
    '6',
    'Start the ring arc at twelve o’clock',
    { contextPct: 74 },
    { label: 'checkpoint', tools: [{ name: 'edit', target: 'components.css' }], tail: '18.6k', time: '20 min ago' },
  ),
  turn(
    '7',
    'Review the mobile layout at 360px',
    { contextPct: 91, down: false, isLeaf: true },
    {
      tools: [{ name: 'read', target: 'mobile.css' }],
      tail: '22.9k',
      time: 'just now',
      current: true,
      actions: { ...ALL, go: false },
    },
  ),
];

interface GraphArgs {
  rows: PkGraphRowData[];
  /** Index of the selected row, -1 for none. */
  selected: number;
  onActivated: (row: PkGraphRowData) => void;
  onAction: (id: string, row: PkGraphRowData) => void;
}

export default {
  title: 'Navigation/Session graph',
  args: { rows: SESSION, selected: 6, onActivated: fn(), onAction: fn() },
  argTypes: { selected: { control: { type: 'number', min: -1, max: SESSION.length - 1, step: 1 } } },
  render: (args) => ({
    props: args,
    moduleMetadata: { imports: [PkGraphRow] },
    template: `
      <div>
        <div
          class="pk-graph rounded-lg"
          role="listbox"
          tabindex="0"
          aria-label="Session graph"
          [attr.aria-activedescendant]="selected >= 0 ? 'turn-' + selected : null"
          (keydown.arrowdown)="$event.preventDefault(); selected = selected + 1 < rows.length ? selected + 1 : selected"
          (keydown.arrowup)="$event.preventDefault(); selected = selected > 0 ? selected - 1 : 0"
          (keydown.home)="$event.preventDefault(); selected = 0"
          (keydown.end)="$event.preventDefault(); selected = rows.length - 1"
          (keydown.enter)="selected >= 0 && onActivated(rows[selected])"
        >
          @for (row of rows; track $index) {
            <pk-graph-row
              [id]="'turn-' + $index" [row]="row"
              [lanes]="2"
              [selected]="selected === $index"
              (picked)="selected = $index"
              (activated)="onActivated(row)"
              (action)="onAction($event.id, row)"
            />
          }
        </div>
        <div class="pk-graph-foot">
          @if (rows[selected]) {
            <span class="cur">{{ rows[selected].title }}</span>
          } @else {
            <span>Nothing selected</span>
          }
          <span style="margin-left: auto">Use ↑ and ↓ to select</span>
        </div>
      </div>
    `,
  }),
} satisfies Meta<GraphArgs>;

type Story = StoryObj<GraphArgs>;

/** The current leaf is selected, its ring is hot and the go action is hidden because you are already here. */
export const Session: Story = {};

/** No selection, the rows show their times until hovered or picked. */
export const Unselected: Story = { args: { selected: -1 } };

export const ExpandedBranch: Story = {
  args: {
    selected: 3,
    rows: [
      SESSION[0],
      SESSION[1],
      { ...SESSION[2], chevron: '▾', summary: '2 turns in this branch', node: { ...SESSION[2].node, down: true } },
      turn(
        '3',
        'Try a canvas renderer',
        { lane: 1, through: [0], onActivePath: false },
        { side: true, tools: [{ name: 'edit', target: 'canvas.ts' }], time: '1 h ago' },
      ),
      turn(
        '4',
        'Check the bundle size',
        { lane: 1, through: [0], onActivePath: false, down: false },
        { side: true, tools: [{ name: 'bash', target: 'pnpm build' }], time: '48 min ago' },
      ),
      turn(
        '',
        'Branch summary',
        { kind: 'branch_summary' },
        { dim: true, summary: 'Kept inline SVG for its smaller bundle.', actions: { ...ALL, edit: false } },
      ),
      turn('', 'Next turn continues here', { kind: 'ghost', down: false }, { dim: true, actions: NONE }),
    ],
  },
};
