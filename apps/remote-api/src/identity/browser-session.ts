import type { CookieOptions } from 'express';

export class BrowserCookies {
  static readonly SESSION = '__Host-pi-kit-remote';
  static readonly LOGIN = '__Host-pi-kit-login';
  static readonly REAUTHENTICATE = '__Host-pi-kit-reauthenticate';
  static readonly REAUTHENTICATE_MAX_AGE = 30 * 24 * 60 * 60_000;
  static readonly OPTIONS: CookieOptions = {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
  };

  static read(header: string | undefined, name: string): string | undefined {
    const match = header
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(name + '='));
    return match?.slice(name.length + 1);
  }
}
