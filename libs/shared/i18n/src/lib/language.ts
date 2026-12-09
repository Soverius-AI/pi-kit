import { DOCUMENT, registerLocaleData } from '@angular/common';
import { HttpClient, provideHttpClient } from '@angular/common/http';
import {
  Injectable,
  InjectionToken,
  computed,
  inject,
  isDevMode,
  makeEnvironmentProviders,
  provideAppInitializer,
  signal,
} from '@angular/core';
import { TranslocoService, provideTransloco, type TranslocoLoader, type Translation } from '@jsverse/transloco';
import { firstValueFrom, forkJoin } from 'rxjs';

export const LANGUAGES = ['en', 'de'] as const;
export type LanguageCode = (typeof LANGUAGES)[number];
export type Translate = (key: string, params?: Record<string, unknown>) => string;
export const isLanguage = (value: unknown): value is LanguageCode => value === 'en' || value === 'de';
export type LanguageScope = 'cloud';
export const LANGUAGE_SCOPES = new InjectionToken<readonly LanguageScope[]>('LANGUAGE_SCOPES', { factory: () => [] });

/** Use the cached preference for the first paint; ViewPrefs reconciles it with the database. */
export function readLanguagePreference(cached?: string | null): LanguageCode {
  try {
    const value: unknown = JSON.parse(
      (cached === undefined ? localStorage.getItem('pi-kit.look') : cached) ?? '{}',
    ).language;
    return isLanguage(value) ? value : 'en';
  } catch {
    return 'en';
  }
}

/** Transloco's loader: fetches `./i18n/<language>.json`, or `./i18n/<scope>/<language>.json` for a scope the app provides, for `en` and `de` only. */
@Injectable({ providedIn: 'root' })
export class LanguageLoader implements TranslocoLoader {
  private readonly http = inject(HttpClient);
  private readonly scopes: readonly string[] = inject(LANGUAGE_SCOPES);

  getTranslation(path: string) {
    const [language, scope, ...rest] = path.split('/').reverse();
    if (!isLanguage(language) || rest.length || (scope !== undefined && !this.scopes.includes(scope)))
      throw new Error(`Unsupported language: ${path}`);
    // Relative to the renderer document, including the packaged Electron renderer.
    return this.http.get<Translation>(`./i18n/${path}.json`);
  }
}

/**
 * The UI language: the active code and locale as signals, `t` for translating in class code, and `activate`, which
 * loads a catalog and its scopes in full before switching to it and keeps the current UI (with `error` set) when the load fails.
 */
@Injectable({ providedIn: 'root' })
export class Language {
  private readonly transloco = inject(TranslocoService);
  private readonly document = inject(DOCUMENT);
  private readonly scopes = inject(LANGUAGE_SCOPES);
  private revision = 0;
  readonly code = computed(() => this.transloco.activeLang() as LanguageCode);
  readonly locale = computed(() => (this.code() === 'de' ? 'de-DE' : 'en-US'));
  private readonly loadError = signal(false);
  readonly error = this.loadError.asReadonly();

  /** Reading activeLang makes class methods and computed labels reactive, just like TranslocoPipe. */
  readonly t: Translate = (key, params = {}) => this.transloco.translate<string>(key, params, this.code());

  async initialize(preference = readLanguagePreference()): Promise<void> {
    await this.load('en');
    await this.activate(preference);
  }

  /** Keep the current UI until the entire requested catalog is ready. The latest choice wins. */
  async activate(code: LanguageCode): Promise<boolean> {
    const revision = ++this.revision;
    this.loadError.set(false);
    try {
      await Promise.all([
        this.load(code),
        code === 'de'
          ? import('@angular/common/locales/de').then((locale) => registerLocaleData(locale.default))
          : Promise.resolve(),
      ]);
      if (revision !== this.revision) return false;
      this.transloco.setActiveLang(code);
      this.document.documentElement.lang = code;
      return true;
    } catch {
      if (revision === this.revision) this.loadError.set(true);
      return false;
    }
  }

  private load(code: LanguageCode): Promise<unknown> {
    return firstValueFrom(
      forkJoin([code, ...this.scopes.map((scope) => `${scope}/${code}`)].map((path) => this.transloco.load(path))),
    );
  }
}

export function provideLanguage(
  readPreference: () => LanguageCode = readLanguagePreference,
  scopes: readonly LanguageScope[] = [],
) {
  return makeEnvironmentProviders([
    provideHttpClient(),
    { provide: LANGUAGE_SCOPES, useValue: scopes },
    provideTransloco({
      config: {
        availableLangs: [...LANGUAGES],
        defaultLang: 'en',
        // Loading failures stay errors so a failed locale can be retried; Language keeps the current UI.
        reRenderOnLangChange: true,
        failedRetries: 1,
        prodMode: !isDevMode(),
      },
      loader: LanguageLoader,
    }),
    provideAppInitializer(() => inject(Language).initialize(readPreference())),
  ]);
}
