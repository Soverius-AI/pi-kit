import 'reflect-metadata';
import type { Mailer } from '@nestjs/mail';
import type { CloudLocale } from '@pi-kit/remote-protocol';
import { describe, expect, it, vi } from 'vitest';
import type { CloudMailTransport } from '../mail/cloud-mail.transport';
import type { TeamAccess } from './team-access.service';
import { TeamInvitationEmail } from './team-invitation-email';
import type { TeamInvitationRegistry } from './team-invitation-registry.service';
import { TeamInvitationsService } from './team-invitations.service';
import { TeamMembersService } from './team-members.service';

const TEAM = '1d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01';

describe('Team invitation delivery', () => {
  it.each<[CloudLocale | undefined, string]>([
    ['de', 'Engineering bei pi-kit Cloud beitreten'],
    ['en', 'Join Engineering on pi-kit Cloud'],
    [undefined, 'Join Engineering on pi-kit Cloud'],
  ])('mails the invitation in the language chosen for it (%s)', async (locale, subject) => {
    type Sent = { to: string; data: Parameters<TeamInvitationEmail['render']>[0] };
    const sent: Sent[] = [];
    const mailer = { send: vi.fn(async (_mail: unknown, options: Sent) => sent.push(options)) };
    const registry = {
      reserve: vi.fn(async () => ({
        id: 'invitation',
        email: 'guest@example.test',
        role: 'viewer' as const,
        team: 'Engineering',
        locale,
      })),
      markDelivery: vi.fn(async () => undefined),
    };
    const invitations = new TeamInvitationsService(
      { requireOwnership: async () => undefined } as unknown as TeamAccess,
      registry as unknown as TeamInvitationRegistry,
      new TeamMembersService(),
      mailer as unknown as Mailer,
      { from: 'cloud@example.test' } as CloudMailTransport,
    );
    await invitations.send(TEAM, 'owner-a', 'https://cloud.example.test', {
      invite: { email: 'guest@example.test', role: 'viewer' },
    });
    expect(mailer.send).toHaveBeenCalledWith(TeamInvitationEmail, expect.anything());
    expect(sent[0].to).toBe('guest@example.test');
    expect(sent[0].data).toMatchObject({ team: 'Engineering', role: 'viewer', locale });
    expect(sent[0].data.url).toMatch(/^https:\/\/cloud\.example\.test\/#invite=[A-Za-z0-9_-]{43}$/);
    expect(new TeamInvitationEmail().render(sent[0].data).subject).toBe(subject);
    expect(registry.markDelivery).toHaveBeenCalledWith('invitation', expect.any(String), 'sent');
  });
});
