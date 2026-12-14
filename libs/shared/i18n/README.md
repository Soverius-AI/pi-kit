# Interface localization

The shared registry in `src/locales.ts` defines the interface languages for desktop, Cloud and the mobile apps.
English (`en`) is the default. The other catalogs are German (`de`), Turkish (`tr`), Simplified Chinese (`zh-Hans`),
Japanese (`ja`), French (`fr`), Italian (`it`), Spanish (`es`), Swedish (`sv`), Norwegian Bokmål (`nb`),
Greek (`el`), Hebrew (`he`, right to left), Russian (`ru`), Ukrainian (`uk`) and Polish (`pl`).
`provideLanguage()` loads the selected JSON asset before the first render. Angular copies
`src/lib/translations/*.json` to the renderer’s `i18n/` directory, including desktop builds.
Angular loads locale data for dates and numbers on demand.
The desktop tray receives its translated labels from the renderer through `PiKitBridge`.

Settings → General → Language writes through `ViewPrefs`: SQLite is authoritative and
`pi-kit.look` caches the preference for the next first paint. The current interface remains
usable during a download or failure. Failed loads can be retried; the latest language choice wins.

Use `TranslocoPipe` for template messages and `Language.t` inside computed labels, methods,
and store features. Pure presentation helpers take a `Translate` function explicitly, so
metadata and settings search react to language changes without Angular dependencies in the helpers.
User messages, model responses, file/code contents, tool/console output, and external diagnostic
text retain their original content. Localize app-owned state labels around that content.

Store catalogs as nested JSON objects (for example, `settings.language.name` lives at
`{ "settings": { "language": { "name": "Interface language" } } }`). Continue using dotted
lookup paths in templates and TypeScript. Keep message keys descriptive and add the same
interpolation names to every catalog. The checker rejects dotted property names in JSON.
`pnpm check:i18n` verifies catalog parity, parameters, literal references, and template copy.
The check runs in `pnpm check` and when catalog changes are committed. Tests use the real
catalogs through `@pi-kit/i18n/testing`; Angular projects inherit `src/test-providers.ts` and its cache inputs from `nx.json`.

## Scopes

A scope is a second catalog that only one app loads, so the desktop catalog does not grow with it.
pi-kit Cloud is the `cloud` scope: `src/lib/translations/cloud/<language>.json`, without a `cloud` root in the file.
Transloco merges it under its name, so code looks up `cloud.<domain>.<message>` like any other key.
An app opts in with `provideLanguage(readPreference, ['cloud'])` and copies `translations/**/*.json` to `i18n/`;
`Language` then loads `i18n/cloud/<language>.json` together with the main catalog, before the first render and on every switch.
The desktop renderer provides no scope and never requests the file.
`pnpm check:i18n` checks a scope with the rules of the main catalog, reads any `cloud.…` string literal as a key,
and rejects a scoped key used outside the Cloud sources. The testing helpers include the scope.
The Cloud client picks its language in `libs/remote-access/data/src/lib/cloud-language.ts`: the choice saved in `localStorage`
under `pi-kit.cloud.language`, then the first supported browser language, then English. The switch in its
account area calls `Language.activate`, so the interface changes without a reload.
