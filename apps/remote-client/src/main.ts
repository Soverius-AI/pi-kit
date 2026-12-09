import { bootstrapApplication } from '@angular/platform-browser';
import { Capacitor } from '@capacitor/core';
import { appConfig } from './app/app.config';
import { App } from './app/app';

if (Capacitor.isNativePlatform()) {
  document.documentElement.dataset['mobilePlatform'] = Capacitor.getPlatform();
  document.documentElement.dataset['theme'] = 'pi-dark';
}

bootstrapApplication(App, appConfig).catch((err) => console.error(err));
