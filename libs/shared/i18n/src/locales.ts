/** Interface locales shared by desktop, Cloud clients and server. No Angular dependencies. */
export const INTERFACE_LOCALES = {
  en: { name: 'English', locale: 'en-US' },
  de: { name: 'Deutsch', locale: 'de-DE' },
  tr: { name: 'Türkçe', locale: 'tr-TR' },
  'zh-Hans': { name: '简体中文', locale: 'zh-Hans-CN' },
  ja: { name: '日本語', locale: 'ja-JP' },
  fr: { name: 'Français', locale: 'fr-FR' },
  it: { name: 'Italiano', locale: 'it-IT' },
  es: { name: 'Español', locale: 'es-ES' },
  sv: { name: 'Svenska', locale: 'sv-SE' },
  nb: { name: 'Norsk bokmål', locale: 'nb-NO' },
  el: { name: 'Ελληνικά', locale: 'el-GR' },
  he: { name: 'עברית', locale: 'he-IL' },
  ru: { name: 'Русский', locale: 'ru-RU' },
  uk: { name: 'Українська', locale: 'uk-UA' },
  pl: { name: 'Polski', locale: 'pl-PL' },
} as const;

export type LanguageCode = keyof typeof INTERFACE_LOCALES;
export const LANGUAGES = Object.keys(INTERFACE_LOCALES) as [LanguageCode, ...LanguageCode[]];
export const LANGUAGE_OPTIONS = LANGUAGES.map((code) => ({ code, name: INTERFACE_LOCALES[code].name }));
export const isLanguage = (value: unknown): value is LanguageCode =>
  typeof value === 'string' && Object.hasOwn(INTERFACE_LOCALES, value);

/** Browser tags may include script, region or legacy aliases. Only catalog IDs are persisted. */
export function preferredLanguage(tags: readonly (string | null | undefined)[]): LanguageCode {
  for (const tag of tags) {
    if (!tag) continue;
    try {
      const { language } = new Intl.Locale(tag);
      if (language === 'zh') return 'zh-Hans';
      if (language === 'no') return 'nb';
      if (isLanguage(language)) return language;
    } catch {
      // Ignore malformed stored or query-string preferences.
    }
  }
  return 'en';
}
