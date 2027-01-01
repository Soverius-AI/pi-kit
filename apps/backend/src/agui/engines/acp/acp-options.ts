import * as acp from '@agentclientprotocol/sdk/experimental/v2';
import type * as v1 from '@agentclientprotocol/sdk/unstable';
import type { HarnessOption } from '@pi-kit/protocol';

function selectOption(
  id: string,
  option: (acp.SessionConfigSelect | v1.SessionConfigSelect) & { name: string; category?: string | null },
): HarnessOption[] {
  const category = option.category ?? id;
  if (category !== 'model' && category !== 'mode' && category !== 'thought_level') return [];
  const values = option.options.flatMap((item) => ('value' in item ? [item] : item.options));
  return [
    {
      category,
      id,
      name: option.name,
      current: option.currentValue,
      choices: values.map(({ value, name }) => ({ id: value, name })),
    },
  ];
}

export function options(config: acp.SessionConfigOption[] = []): HarnessOption[] {
  return config.flatMap((item) => (acp.SessionConfigOption.isSelect(item) ? selectOption(item.configId, item) : []));
}
export function legacyOptions(
  config: v1.SessionConfigOption[],
  modes?: v1.NewSessionResponse['modes'],
): HarnessOption[] {
  const choices = config.flatMap((item) => (item.type === 'select' ? selectOption(item.id, item) : []));
  if (modes && !config.some((item) => item.id === 'mode' || item.category === 'mode'))
    choices.push({
      id: 'mode',
      category: 'mode',
      name: 'Mode',
      current: modes.currentModeId,
      choices: modes.availableModes.map(({ id, name }) => ({ id, name })),
    });
  return choices;
}
