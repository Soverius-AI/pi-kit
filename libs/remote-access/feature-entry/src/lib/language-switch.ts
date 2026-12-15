import { Component, computed, inject, input } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudLanguage } from '@pi-kit/remote-access/data';

@Component({
  selector: 'pk-language-switch',
  imports: [TranslocoPipe, PkIcon],
  template: `
    <label class="language-switch" [class.compact]="compact()">
      @if (compact()) {
        <pk-icon name="globe" />
      }
      <span>{{ 'cloud.access.language.label' | transloco }}</span>
      @if (compact()) {
        <bdi aria-hidden="true">{{ currentName() }}</bdi>
        <pk-icon name="chevron-down" [size]="13" />
      }
      <select #choice class="select select-sm" (change)="language.choose(choice.value)">
        @for (option of language.options; track option.code) {
          <option
            [value]="option.code"
            [selected]="language.code() === option.code"
            [attr.lang]="option.code"
            dir="auto"
          >
            {{ option.name }}
          </option>
        }
      </select>
    </label>
    @if (language.failed()) {
      <p class="language-problem" role="alert">{{ 'cloud.access.language.failed' | transloco }}</p>
    }
  `,
  styles: `
    .language-switch {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding-inline: 0.75rem;
      font-size: 0.875rem;
    }
    .language-switch .select {
      inline-size: auto;
    }
    .language-switch.compact {
      position: relative;
      display: grid;
      grid-template-columns: 16px auto minmax(0, 1fr) 13px;
      gap: 10px;
      min-height: 38px;
      padding: 8px 10px;
      border-radius: 8px;
      line-height: 1.35;
      color: var(--color-base-content);
    }
    .compact:hover {
      background: color-mix(in srgb, var(--color-base-content) 8%, transparent);
    }
    .compact:has(:focus-visible) {
      outline: 2px solid var(--color-primary);
      outline-offset: -2px;
    }
    .compact :is(pk-icon, bdi) {
      color: var(--pk-muted);
    }
    .compact bdi {
      justify-self: end;
      max-inline-size: 100%;
      font-size: 0.8125rem;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    /* Keep the native picker and its keyboard behavior across the entire menu row. */
    .compact .select {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      cursor: pointer;
      opacity: 0;
    }
    .language-problem {
      padding-inline: 0.75rem;
      font-size: 0.8125rem;
    }
  `,
})
export class LanguageSwitch {
  readonly compact = input(false);
  protected readonly language = inject(CloudLanguage);
  protected readonly currentName = computed(
    () => this.language.options.find((item) => item.code === this.language.code())?.name,
  );
}
