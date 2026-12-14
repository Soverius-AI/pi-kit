import { Component, inject } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudLanguage } from '@pi-kit/remote-access/data';

@Component({
  selector: 'pk-language-switch',
  imports: [TranslocoPipe],
  template: `
    <label class="language-switch">
      <span>{{ 'cloud.access.language.label' | transloco }}</span>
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
    .language-problem {
      padding-inline: 0.75rem;
      font-size: 0.8125rem;
    }
  `,
})
export class LanguageSwitch {
  protected readonly language = inject(CloudLanguage);
}
