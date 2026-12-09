import type { Translate } from '@pi-kit/i18n';
import type { ModelInfo, ModelRef, ThinkingLevel } from '@pi-kit/protocol';

/**
 * The pure parts of the model picker that only the chat reads: what pinning writes and the level of the effort flask. The matcher, the sections and the
 * usage words are in `@pi-kit/ui`, next to the panel that shows them.
 */

// ---- pinning

/** What `enabledModels` holds for one pinned model: `provider/id`, with pi's `:level` suffix when the pin carries a thinking level. */
export const pinPattern = (ref: ModelRef): string =>
  `${ref.provider}/${ref.id}${ref.thinkingLevel ? `:${ref.thinkingLevel}` : ''}`;

/**
 * The pinned set after the pin on a row was clicked: the model leaves it when it is in, joins at the end when it is not. The result is the explicit list pi stores (a glob pattern in
 * the setting is written out as the models it matched, once the person changes the set from here).
 */
export function togglePinned(pinned: readonly ModelRef[], model: Pick<ModelInfo, 'provider' | 'id'>): ModelRef[] {
  const has = pinned.some((p) => p.provider === model.provider && p.id === model.id);
  return has
    ? pinned.filter((p) => !(p.provider === model.provider && p.id === model.id))
    : [...pinned, { provider: model.provider, id: model.id }];
}

// ---- effort and the flask

/** How high the primary colour fills the bowl of the flask, in percent of its height, per level: the chip needs no word. */
export const FLASK_FILL: Readonly<Record<ThinkingLevel, number>> = {
  off: 0,
  minimal: 15,
  low: 30,
  medium: 50,
  high: 65,
  xhigh: 80,
  max: 100,
};

/** The stroke of the flask: muted when off, the text colour for the low levels, the primary from high. */
export type FlaskStroke = 'muted' | 'base' | 'primary';

export function flaskStroke(level: ThinkingLevel): FlaskStroke {
  if (level === 'off') return 'muted';
  return level === 'minimal' || level === 'low' || level === 'medium' ? 'base' : 'primary';
}

/** "Effort: high (⌘⇧E cycles)" */
export const effortTip = (translate: Translate, level: ThinkingLevel): string =>
  translate('chat.modelPicker.effortECycles', { value1: level });
