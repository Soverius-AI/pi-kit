import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { THINKING_LEVELS, type ThinkingLevel } from '@pi-kit/protocol';

/**
 * The effort icon: a 16px laboratory flask whose primary-coloured liquid rises in the bowl with the level, 0 / 15 / 30 / 50 / 65 / 80 / 100 % for
 * off / minimal / low / medium / high / xhigh / max (`FLASK_FILL` in `@pi-kit/chat/util` says the same in numbers). Its stylesheet paints the design system's `flask` and `flask-bowl` icons as two masks and sets `--level`, so a theme
 * restyles it without touching the template. Decorative: the button around it carries the label.
 */
@Component({
  selector: 'pk-flask',
  styleUrl: './flask-icon.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'pk-flask', '[attr.data-level]': 'level()', 'aria-hidden': 'true' },
  template: '',
})
export class FlaskIcon {
  readonly level = input<ThinkingLevel>('off');
}

/** ACP ids are opaque. Use the display name for familiar levels and keep the original id for the wire. */
export function effortFlask(id: string, name?: string): ThinkingLevel {
  const match = (s: string) => THINKING_LEVELS.find((level) => level === s.toLowerCase().replace(/[-_ ]/g, ''));
  return match(id) ?? (name ? match(name) : undefined) ?? 'medium';
}
