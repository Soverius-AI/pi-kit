import { BadRequestException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { CloudConfig } from '../app/cloud-config';
import { Digest } from '../app/digest';
import { RemoteAccessService } from '../identity/access.service';
import { VolatileBrowserSessionStore } from '../identity/browser-session.store';
import type { RemoteOidcService } from '../identity/oidc.service';
import type { NotificationDevices } from './notification-devices.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import type { PushProviders } from './push-providers';

class Relay {
  static readonly device = { platform: 'ios', token: 'ab'.repeat(32) } as const;
  static readonly member = { subject: 'member', personal: false, canAccessTeams: true, canCreateTeam: false };

  readonly access = new RemoteAccessService(new VolatileBrowserSessionStore(), new CloudConfig({}));
  readonly register = vi.fn(async () => true);
  readonly remove = vi.fn(async () => undefined);
  readonly notifications = new NotificationsService(
    { enabled: true, register: this.register, remove: this.remove } as unknown as NotificationDevices,
    { platforms: { ios: true, android: false } } as PushProviders,
    { publicOrigin: 'https://cloud.example.test' } as RemoteOidcService,
    this.access,
  );
  readonly api = new NotificationsController(this.notifications);

  async signIn(verified = true): Promise<string> {
    const verifiedEmail = verified ? 'member@example.test' : undefined;
    const session = await this.access.issueMobileSession({ ...Relay.member, verifiedEmail });
    if (!session) throw new Error('Expected mobile session');
    return `Bearer ${session.token}`;
  }
}

describe('mobile notification routes', () => {
  it('serve only a signed-in mobile account with a verified email', async () => {
    const relay = new Relay();
    const browser = await relay.access.issueBrowserSession({ ...Relay.member, verifiedEmail: 'member@example.test' });
    const unverified = await relay.signIn(false);
    for (const authorization of [undefined, 'Bearer unknown', `Bearer ${browser!.token}`, unverified]) {
      expect(() => relay.api.capabilities(authorization)).toThrow(UnauthorizedException);
      expect(() => relay.api.register(authorization, Relay.device)).toThrow(UnauthorizedException);
      expect(() => relay.api.remove(authorization)).toThrow(UnauthorizedException);
    }
    expect(() => relay.notifications.mobileAccount(unverified)).toThrow(
      'Sign in in the mobile app to manage notifications.',
    );
    expect(relay.register).not.toHaveBeenCalled();
    expect(relay.remove).not.toHaveBeenCalled();
    const authorization = await relay.signIn();
    expect(relay.api.capabilities(authorization)).toEqual({ ios: true, android: false });
    expect(relay.notifications.mobileAccount(authorization)).toEqual({
      session: Digest.sha256(authorization.slice('Bearer '.length)),
      subject: 'member',
      email: 'member@example.test',
    });
  });

  it('register a device for the session that asked and remove it again', async () => {
    const relay = new Relay();
    const authorization = await relay.signIn();
    const session = Digest.sha256(authorization.slice('Bearer '.length));
    await relay.api.register(authorization, Relay.device);
    expect(relay.register.mock.calls).toEqual([[session, 'member', 'member@example.test', Relay.device]]);
    await relay.api.remove(authorization);
    expect(relay.remove.mock.calls).toEqual([[session]]);
  });

  it('refuse a malformed token, a platform without a push provider and a session that ended meanwhile', async () => {
    const relay = new Relay();
    const authorization = await relay.signIn();
    expect(() => relay.api.register(authorization, { platform: 'ios', token: 'short' })).toThrow(BadRequestException);
    await expect(
      relay.api.register(authorization, { platform: 'android', token: 'a'.repeat(40) }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    relay.register.mockResolvedValueOnce(false);
    await expect(relay.api.register(authorization, Relay.device)).rejects.toThrow(
      'The mobile session expired. Sign in again.',
    );
    expect(relay.register).toHaveBeenCalledTimes(1);
  });
});
