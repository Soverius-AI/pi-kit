import { provideEnvironmentInitializer, inject, importProvidersFrom } from '@angular/core';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import en from './lib/translations/en.json';
import de from './lib/translations/de.json';
import cloudEn from './lib/translations/cloud/en.json';
import cloudDe from './lib/translations/cloud/de.json';
export default [
  importProvidersFrom(
    TranslocoTestingModule.forRoot({
      langs: { en, de, 'cloud/en': cloudEn, 'cloud/de': cloudDe },
      translocoConfig: { availableLangs: ['en', 'de'], defaultLang: 'en', reRenderOnLangChange: true },
    }),
  ),
  provideEnvironmentInitializer(() => {
    const service = inject(TranslocoService);
    service.setTranslation(en, 'en');
    service.setTranslation(de, 'de');
    service.setTranslation(cloudEn, 'cloud/en');
    service.setTranslation(cloudDe, 'cloud/de');
    service.setActiveLang('en');
  }),
];
