import { provideBrowserGlobalErrorListeners } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideLanguage, preferredLanguage } from '@pi-kit/i18n';
import { Onboarding } from './app/onboarding';
import { SiteStorage } from './app/storage';

bootstrapApplication(Onboarding, {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideLanguage(() =>
      preferredLanguage([
        new URLSearchParams(location.search).get('lang'),
        SiteStorage.read(SiteStorage.LANGUAGE),
        ...navigator.languages,
        navigator.language,
      ]),
    ),
  ],
}).catch((error) => console.error(error));
