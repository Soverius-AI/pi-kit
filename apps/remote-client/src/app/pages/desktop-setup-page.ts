import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@pi-kit/i18n';

@Component({
  selector: 'pk-desktop-setup-page',
  imports: [RouterLink, TranslocoPipe],
  template: `
    <main class="pk-auth-surface pk-auth-stage desktop-setup">
      <section class="pk-auth-card" aria-labelledby="desktop-setup-heading">
        <h1 class="pk-auth-title" id="desktop-setup-heading">{{ 'cloud.access.desktopSetup.heading' | transloco }}</h1>
        <p>{{ 'cloud.access.desktopSetup.help' | transloco }}</p>
        <a class="btn" routerLink="/">{{ 'cloud.access.desktopSetup.open' | transloco }}</a>
      </section>
    </main>
  `,
  styles: `
    .desktop-setup {
      display: grid;
      place-items: center;
      min-height: 100dvh;
      padding: 1.5rem;
    }
    .pk-auth-card {
      display: grid;
      gap: 0.75rem;
      max-width: 28rem;
      justify-items: start;
    }
  `,
})
export class DesktopSetupPage {}
