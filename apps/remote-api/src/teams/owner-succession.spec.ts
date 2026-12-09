import type { RemoteTeamRole } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import { OwnerSuccession, type Handover } from './owner-succession';

const roles = (entries: Record<string, RemoteTeamRole>) => new Map(Object.entries(entries));

describe('owner transfer', () => {
  it('hands ownership only from the current owner to an existing member', () => {
    expect(OwnerSuccession.decideTransfer('alice', 'bob', { roles: roles({ alice: 'owner', bob: 'viewer' }) })).toBe(
      'transfer',
    );
    expect(OwnerSuccession.decideTransfer('alice', 'bob', { roles: roles({ alice: 'owner', bob: 'operator' }) })).toBe(
      'transfer',
    );
    expect(OwnerSuccession.decideTransfer('alice', 'carol', { roles: roles({ alice: 'owner' }) })).toBe('not-member');
    expect(OwnerSuccession.decideTransfer('alice', 'alice', { roles: roles({ alice: 'owner' }) })).toBe('same-person');
  });

  it('rejects members and outsiders without revealing who owns the team', () => {
    const state = { roles: roles({ alice: 'owner', bob: 'operator' }) };
    expect(OwnerSuccession.decideTransfer('bob', 'alice', state)).toBe('forbidden');
    expect(OwnerSuccession.decideTransfer('bob', 'carol', state)).toBe('forbidden');
    expect(OwnerSuccession.decideTransfer('mallory', 'bob', { roles: roles({ alice: 'owner', bob: 'viewer' }) })).toBe(
      'forbidden',
    );
  });

  it('treats a retry of the latest handover as done and refuses an older or foreign one', () => {
    const handover: Handover = { action: 'owner.transferred', actor: 'alice', target: 'bob' };
    const after = { roles: roles({ alice: 'operator', bob: 'owner' }), lastHandover: handover };
    expect(OwnerSuccession.decideTransfer('alice', 'bob', after)).toBe('unchanged');
    expect(
      OwnerSuccession.decideTransfer('carol', 'bob', { ...after, roles: roles({ carol: 'viewer', bob: 'owner' }) }),
    ).toBe('forbidden');
    const later = {
      roles: roles({ alice: 'operator', carol: 'owner', bob: 'operator' }),
      lastHandover: { action: 'owner.transferred', actor: 'bob', target: 'carol' } as const,
    };
    expect(OwnerSuccession.decideTransfer('alice', 'bob', later)).toBe('forbidden');
    expect(OwnerSuccession.decideTransfer('alice', 'bob', { ...after, roles: roles({ bob: 'owner' }) })).toBe(
      'forbidden',
    );
  });

  it('refuses to act on a team that does not have exactly one owner', () => {
    const twoOwners = { roles: roles({ alice: 'owner', bob: 'viewer', dan: 'owner' }) };
    expect(OwnerSuccession.decideTransfer('alice', 'bob', twoOwners)).toBe('conflict');
  });
});

describe('operator recovery', () => {
  it('replaces the named owner with an existing member', () => {
    const state = { roles: roles({ alice: 'owner', bob: 'operator' }) };
    expect(OwnerSuccession.decideRecovery('alice', 'bob', state)).toBe('transfer');
    expect(OwnerSuccession.decideRecovery('alice', 'carol', state)).toBe('not-member');
    expect(OwnerSuccession.decideRecovery('alice', 'alice', state)).toBe('same-person');
  });

  it('does not overwrite an owner change it did not expect', () => {
    const moved = {
      roles: roles({ alice: 'operator', bob: 'owner', carol: 'viewer' }),
      lastHandover: { action: 'owner.transferred', actor: 'alice', target: 'bob' } as const,
    };
    expect(OwnerSuccession.decideRecovery('alice', 'carol', moved)).toBe('conflict');
    expect(OwnerSuccession.decideRecovery('alice', 'bob', moved)).toBe('conflict');
  });

  it('completes a repeated recovery without a second change', () => {
    const recovered = {
      roles: roles({ alice: 'operator', bob: 'owner' }),
      lastHandover: { action: 'owner.recovered', actor: 'deployment:ops', target: 'bob' } as const,
    };
    expect(OwnerSuccession.decideRecovery('alice', 'bob', recovered)).toBe('unchanged');
  });
});
