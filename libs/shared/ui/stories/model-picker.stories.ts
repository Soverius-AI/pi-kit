import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkSelectTrigger } from '@pi-kit/design-system';
import type { ModelInfo, ModelRef } from '@pi-kit/protocol';
import { ModelPanel } from '../src/lib/model-picker/model-panel';
import { modelKey } from '../src/lib/model-picker/model-picker';

const models: ModelInfo[] = [
  {
    provider: 'openrouter',
    id: 'review',
    name: 'Review',
    contextWindow: 128000,
    reasoning: true,
    levels: ['off', 'low', 'high'],
    costInput: 2,
    costOutput: 8,
  },
  {
    provider: 'openrouter',
    id: 'quick',
    name: 'Quick',
    contextWindow: 64000,
    reasoning: false,
    levels: ['off'],
    costInput: 0.5,
    costOutput: 2,
  },
  { provider: 'local', id: 'local-code', name: 'Code', contextWindow: 32000, reasoning: false, levels: ['off'] },
];

export default {
  title: 'Controls/Model picker',
  component: ModelPanel,
  parameters: {
    controls: { include: ['running', 'error', 'manageModels', 'models', 'providers', 'current', 'pinned'] },
  },
  args: {
    models,
    providers: [
      { id: 'openrouter', name: 'OpenRouter', kind: 'api-key' },
      { id: 'local', name: 'Local', kind: 'local', address: 'localhost:8080' },
    ],
    current: models[0],
    pinned: [models[0]],
    running: false,
    manageModels: true,
  },
  render: (args) => ({
    moduleMetadata: { imports: [PkSelectTrigger] },
    props: {
      ...args,
      open: true,
      settings: false,
      pin: (pinned: ModelRef[], model: ModelInfo) => {
        const rest = pinned.filter((item) => modelKey(item) !== modelKey(model));
        return rest.length === pinned.length ? [...pinned, model] : rest;
      },
    },
    template: `
      <div class="relative flex justify-end max-w-lg">
        <button pkSelectTrigger class="btn btn-sm" aria-haspopup="dialog"
          (click)="open = !open; settings = false" [attr.aria-expanded]="open">
          {{current?.name || 'Choose a model'}}
        </button>
        @if(open) {
          <pk-model-panel placement="down" [models]="models" [providers]="providers" [current]="current" [pinned]="pinned"
            [error]="error" [running]="running" [manageModels]="manageModels" (togglePin)="pinned = pin(pinned,$event)"
            (pick)="current = $event; open = false" (dismiss)="open = false" (manage)="settings = true; open = false" />
        }
      </div>
      @if(settings) {<output class="block t-sm mt-4">Manage models selected</output>}`,
  }),
} satisfies Meta<ModelPanel>;

type Story = StoryObj<ModelPanel>;
export const Pinned: Story = {};
export const Running: Story = { args: { running: true, pinned: [] } };
export const Unavailable: Story = {
  args: {
    models: [],
    providers: [],
    pinned: [],
    current: null,
    error: 'Unable to load models. Check your connection.',
  },
};

export const Loading: Story = { args: { models: [], providers: [], pinned: [], current: null } };
