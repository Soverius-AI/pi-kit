import { Component, computed, input, output } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { LanguageSwitch } from '@pi-kit/remote-access/feature-entry';
import type { RemoteCloud } from '@pi-kit/remote-protocol';

@Component({
  selector: 'pk-desktop-profile-menu',
  imports: [PkIcon, LanguageSwitch, TranslocoPipe],
  templateUrl: './desktop-profile-menu.html',
  styleUrl: './desktop-profile-menu.css',
  host: { '[class.collapsed]': 'collapsed()' },
})
export class DesktopProfileMenu {
  readonly account = input<RemoteCloud | null>(null);
  readonly securityUrl = input<string | null | undefined>();
  readonly collapsed = input(false);
  readonly active = input(false);
  readonly paired = input(false);
  readonly signingOut = input(false);
  readonly openAccount = output();
  readonly signOut = output();

  protected readonly userName = computed(() => (this.paired() ? '' : (this.account()?.displayName?.trim() ?? '')));
  protected readonly userInitial = computed(() => {
    const words = this.userName().split(/\s+/);
    const initials = words.length > 1 ? [words[0], words[words.length - 1]] : words;
    return initials
      .map((word) => Array.from(word)[0])
      .join('')
      .toUpperCase();
  });
}
