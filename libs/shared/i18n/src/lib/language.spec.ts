import { LANGUAGES, preferredLanguage } from '../locales';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import en from './translations/en.json';
import de from './translations/de.json';
import cloudEn from './translations/cloud/en.json';
import cloudDe from './translations/cloud/de.json';
import { english, german } from '../testing';
import { LANGUAGE_SCOPES, Language, LanguageLoader, readLanguagePreference } from './language';

describe('Language', () => {
  let http: HttpTestingController;
  let language: Language;

  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTransloco({
          config: { availableLangs: ['en', 'de'], defaultLang: 'en', reRenderOnLangChange: true, failedRetries: 0 },
          loader: LanguageLoader,
        }),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    language = TestBed.inject(Language);
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
    document.documentElement.lang = 'en';
  });

  it('starts in English and loads catalogs relative to the renderer document', async () => {
    const initialized = language.initialize();
    http.expectOne('./i18n/en.json').flush(en);
    await initialized;
    expect(language.code()).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(language.t('settings.language.name')).toBe('Interface language');
  });

  it('uses a saved German preference on the first render', async () => {
    localStorage.setItem('pi-kit.look', JSON.stringify({ language: 'de' }));
    const initialized = language.initialize();
    http.expectOne('./i18n/en.json').flush(en);
    await Promise.resolve();
    http.expectOne('./i18n/de.json').flush(de);
    await initialized;
    expect(language.code()).toBe('de');
    expect(language.locale()).toBe('de-DE');
    expect(document.documentElement.lang).toBe('de');
    expect(language.t('settings.language.name')).toBe('Sprache der Oberfläche');
  });

  it('uses a prepared desktop preference without accessing synchronous browser storage', async () => {
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Desktop bootstrap must use its prepared cache');
    });
    const initialized = language.initialize(readLanguagePreference('{"language":"de"}'));
    http.expectOne('./i18n/en.json').flush(en);
    await Promise.resolve();
    http.expectOne('./i18n/de.json').flush(de);
    await initialized;
    expect(language.code()).toBe('de');
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps the latest choice when an older language request finishes later', async () => {
    const german = language.activate('de');
    const pending = http.expectOne('./i18n/de.json');
    const english = language.activate('en');
    http.expectOne('./i18n/en.json').flush(en);
    expect(await english).toBe(true);
    pending.flush(de);
    expect(await german).toBe(false);
    expect(language.code()).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('keeps the current interface on a load failure and permits a retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failed = language.activate('de');
    http.expectOne('./i18n/de.json').flush('offline', { status: 503, statusText: 'Unavailable' });
    expect(await failed).toBe(false);
    expect(language.code()).toBe('en');
    expect(language.error()).toBe(true);
    const retried = language.activate('de');
    http.expectOne('./i18n/de.json').flush(de);
    expect(await retried).toBe(true);
    expect(language.error()).toBe(false);
    expect(language.t('settings.language.heading')).toBe('Sprache');
  });

  it('refuses a scope the app does not provide', () => {
    expect(() => TestBed.inject(LanguageLoader).getTranslation('cloud/en')).toThrow('Unsupported language: cloud/en');
  });

  it.each([null, '{broken', '{}', '{"language":"xx"}', '{"language":null}'])(
    'falls back to English for an absent or invalid cached preference: %s',
    (value) => {
      if (value !== null) localStorage.setItem('pi-kit.look', value);
      expect(readLanguagePreference()).toBe('en');
    },
  );
});

describe('Language with the Cloud scope', () => {
  let http: HttpTestingController;
  let language: Language;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: LANGUAGE_SCOPES, useValue: ['cloud'] },
        provideTransloco({
          config: { availableLangs: ['en', 'de'], defaultLang: 'en', reRenderOnLangChange: true, failedRetries: 0 },
          loader: LanguageLoader,
        }),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    language = TestBed.inject(Language);
  });

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
    document.documentElement.lang = 'en';
  });

  it('loads the Cloud catalog beside the main one before the first render', async () => {
    const initialized = language.initialize('de');
    http.expectOne('./i18n/en.json').flush(en);
    http.expectOne('./i18n/cloud/en.json').flush(cloudEn);
    await new Promise((resolve) => setTimeout(resolve));
    http.expectOne('./i18n/de.json').flush(de);
    http.expectOne('./i18n/cloud/de.json').flush(cloudDe);
    await initialized;
    expect(language.code()).toBe('de');
    expect(language.t('cloud.common.close')).toBe('Schließen');
    expect(language.t('cloud.teams.join.heading', { team: 'Atlas' })).toBe('Atlas beitreten');
    expect(language.t('settings.language.heading')).toBe('Sprache');
  });

  it('keeps the current interface when the Cloud catalog of a language fails to load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failed = language.activate('de');
    http.expectOne('./i18n/de.json').flush(de);
    http.expectOne('./i18n/cloud/de.json').flush('offline', { status: 503, statusText: 'Unavailable' });
    expect(await failed).toBe(false);
    expect(language.code()).toBe('en');
    expect(language.error()).toBe(true);
  });

  it('gives specs the Cloud catalog through the testing translators', () => {
    expect(english('cloud.common.cost.lessThan', { amount: '$0.0001' })).toBe('Less than $0.0001');
    expect(german('cloud.common.close')).toBe('Schließen');
    expect(english('settings.language.name')).toBe('Interface language');
  });
});

it('resolves regional and legacy browser tags to the supported catalog codes', () => {
  expect(LANGUAGES).toHaveLength(15);
  for (const lang of LANGUAGES) expect(preferredLanguage([lang])).toBe(lang);
  expect(
    [
      'tr-TR',
      'zh-CN',
      'ja-JP',
      'fr-FR',
      'it-IT',
      'es-MX',
      'sv-SE',
      'no-NO',
      'el-GR',
      'iw-IL',
      'ru-RU',
      'uk-UA',
      'pl-PL',
    ].map((tag) => preferredLanguage([tag])),
  ).toEqual(['tr', 'zh-Hans', 'ja', 'fr', 'it', 'es', 'sv', 'nb', 'el', 'he', 'ru', 'uk', 'pl']);
  expect(preferredLanguage(['invalid_locale', 'ar', 'de-AT'])).toBe('de');
});
