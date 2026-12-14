import { Injectable, inject } from '@angular/core';
import { Language, isLanguage, preferredLanguage, type LanguageCode } from '@pi-kit/i18n';
import { CloudHttp } from '@pi-kit/remote-cloud-http';

@Injectable({ providedIn: 'root' })
export class CloudLanguage {
  private static readonly key = 'pi-kit.cloud.language';
  private readonly language = inject(Language);
  readonly code = this.language.code;
  readonly options = this.language.options;
  readonly failed = this.language.error;

  static preferred(): LanguageCode {
    const saved = CloudLanguage.saved();
    if (saved) return saved;
    return preferredLanguage([...(navigator.languages ?? []), navigator.language]);
  }

  private static saved(): LanguageCode | undefined {
    try {
      const value: unknown = localStorage.getItem(CloudLanguage.key);
      return isLanguage(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  report(): void {
    void new CloudHttp()
      .response('/account/locale', { method: 'PUT', body: { locale: this.code() } })
      .catch(() => undefined);
  }

  async choose(code: string): Promise<void> {
    if (!isLanguage(code) || !(await this.language.activate(code))) return;
    try {
      localStorage.setItem(CloudLanguage.key, code);
    } catch {
      return;
    }
  }
}
