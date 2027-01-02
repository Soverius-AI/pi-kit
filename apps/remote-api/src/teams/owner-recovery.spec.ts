import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RelayLease } from '../database/relay-lease';
import { SchemaTestDatabase } from '../database/schema-test-database';
import { OwnerRecovery } from './owner-recovery';

describe.skipIf(!SchemaTestDatabase.url)('Owner recovery', () => {
  const fixture = SchemaTestDatabase.forSuite();
  let team: string;

  const recover = (expectedOwner: string, subject: string, issuer = SchemaTestDatabase.issuer, id = team) =>
    OwnerRecovery.run({ url: fixture.migratorUrl() }, issuer, {
      team: id,
      expectedOwner,
      subject,
      operator: 'ticket-42',
    });

  beforeAll(() => SchemaTestDatabase.openWithoutTls());

  beforeEach(async () => {
    await fixture.seed`truncate remote_team cascade`;
    team = await fixture.team('Team', { 'owner-a': 'owner', 'operator-b': 'operator' });
  });

  it('makes an existing member the owner and audits who replaced whom', async () => {
    expect(await recover('owner-a', 'operator-b')).toBe('transfer');
    expect(await fixture.roles(team)).toEqual({ 'operator-b': 'owner', 'owner-a': 'operator' });
    expect(await fixture.audit(team)).toEqual([
      { actor: 'deployment:ticket-42', action: 'owner.recovered', target: 'operator-b' },
      { actor: 'deployment:ticket-42', action: 'owner.replaced', target: 'owner-a' },
    ]);
    expect(await recover('owner-a', 'operator-b')).toBe('unchanged');
    expect(await fixture.audit(team)).toHaveLength(2);
  });

  it('changes nothing when the request does not match the team', async () => {
    expect(await recover('operator-b', 'owner-a')).toBe('conflict');
    expect(await recover('owner-a', 'stranger')).toBe('not-member');
    expect(await recover('owner-a', 'owner-a')).toBe('same-person');
    await expect(
      recover('owner-a', 'operator-b', SchemaTestDatabase.issuer, '1d1f3b1e-8f0a-4c7e-9b9e-0a8c2f6d1e01'),
    ).rejects.toThrow('The team does not exist in this Cloud database.');
    await expect(recover('owner-a', 'operator-b', 'https://other.example.test/realms/pi-kit')).rejects.toThrow(
      'The team database is bound to another Keycloak issuer.',
    );
    expect(await fixture.roles(team)).toEqual({ 'operator-b': 'operator', 'owner-a': 'owner' });
    expect(await fixture.audit(team)).toEqual([]);
  });

  it('refuses to run while a relay serves the database', async () => {
    const relay = fixture.superuser();
    await relay`select pg_advisory_lock(${RelayLease.LOCK})`;
    await expect(recover('owner-a', 'operator-b')).rejects.toThrow(
      'Stop the active Cloud relay before recovering team ownership.',
    );
    await relay`select pg_advisory_unlock(${RelayLease.LOCK})`;
    expect(await fixture.roles(team)).toEqual({ 'operator-b': 'operator', 'owner-a': 'owner' });
  });
});
