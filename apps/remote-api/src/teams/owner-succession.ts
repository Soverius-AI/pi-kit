import type { RemoteTeamRole } from '@pi-kit/remote-protocol';

export type Handover = { action: 'owner.transferred' | 'owner.recovered'; actor: string; target: string };

export type SuccessionState = {
  roles: ReadonlyMap<string, RemoteTeamRole>;
  lastHandover?: Handover;
};

export type SuccessionDecision = 'transfer' | 'unchanged' | 'same-person' | 'not-member' | 'forbidden' | 'conflict';

export class OwnerSuccession {
  static readonly TRANSFERRED = 'owner.transferred';
  static readonly RECOVERED = 'owner.recovered';

  static decideTransfer(actor: string, recipient: string, state: SuccessionState): SuccessionDecision {
    if (actor === recipient) return 'same-person';
    const actorRole = state.roles.get(actor);
    const recipientRole = state.roles.get(recipient);
    if (actorRole === 'owner') {
      if (OwnerSuccession.owners(state.roles).length !== 1) return 'conflict';
      return recipientRole ? 'transfer' : 'not-member';
    }
    const retry =
      actorRole !== undefined &&
      recipientRole === 'owner' &&
      state.lastHandover?.action === OwnerSuccession.TRANSFERRED &&
      state.lastHandover.actor === actor &&
      state.lastHandover.target === recipient;
    return retry ? 'unchanged' : 'forbidden';
  }

  static decideRecovery(expectedOwner: string, recipient: string, state: SuccessionState): SuccessionDecision {
    if (expectedOwner === recipient) return 'same-person';
    const current = OwnerSuccession.owners(state.roles);
    if (current.length === 1 && current[0] === expectedOwner) {
      return state.roles.get(recipient) ? 'transfer' : 'not-member';
    }
    const retry =
      current.length === 1 &&
      current[0] === recipient &&
      state.lastHandover?.action === OwnerSuccession.RECOVERED &&
      state.lastHandover.target === recipient;
    return retry ? 'unchanged' : 'conflict';
  }

  private static owners(roles: SuccessionState['roles']): string[] {
    return [...roles].filter(([, role]) => role === 'owner').map(([subject]) => subject);
  }
}
