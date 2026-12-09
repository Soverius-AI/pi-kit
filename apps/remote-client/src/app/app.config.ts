import { ApplicationConfig, inject, provideAppInitializer, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';

import { provideLanguage } from '@pi-kit/i18n';
import { Capacitor } from '@capacitor/core';
import { CloudLanguage } from '@pi-kit/remote-access/data';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import { appRoutes } from './app.routes';
import { CapacitorCloudPlatform } from './capacitor-cloud-platform';
import { NativeNotifications } from './native-notifications';
import { NativeShellTexts } from './native-shell-texts';
import { CloudNavigation } from './routing/cloud-navigation';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideLanguage(CloudLanguage.preferred, ['cloud']),
    provideRouter(appRoutes, withComponentInputBinding()),
    { provide: CloudPlatform, useClass: Capacitor.isNativePlatform() ? CapacitorCloudPlatform : WebCloudPlatform },
    provideAppInitializer(() => inject(NativeShellTexts).start()),
    provideAppInitializer(() => inject(CloudNavigation).start()),
    provideAppInitializer(() => inject(NativeNotifications).start()),
  ],
};
