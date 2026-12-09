import { RemoteSubjectSchema, RemoteTeamIdSchema } from '@pi-kit/remote-protocol';
import { z } from 'zod';
import type { DatabaseLogin } from '../app/cloud-config';
import { CloudMaintenance } from '../database/cloud-maintenance';
import { OwnerSuccession, type SuccessionDecision } from './owner-succession';
import { TeamAuditRepository } from './team-audit.repository';
import { TeamMembership } from './team-membership.service';
import { TeamRepository } from './team.repository';

export const OwnerRecoverySchema = z
  .object({
    team: RemoteTeamIdSchema,
    expectedOwner: RemoteSubjectSchema,
    subject: RemoteSubjectSchema,
    operator: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/),
  })
  .strict();

export type OwnerRecoveryRequest = z.infer<typeof OwnerRecoverySchema>;

export class OwnerRecovery {
  static async run(login: DatabaseLogin, issuer: string, request: OwnerRecoveryRequest): Promise<SuccessionDecision> {
    const { team, expectedOwner, subject, operator } = OwnerRecoverySchema.parse(request);
    return CloudMaintenance.run(
      login,
      issuer,
      'Stop the active Cloud relay before recovering team ownership.',
      async (tx) => {
        const state = await TeamRepository.readSuccession(tx, team, [expectedOwner, subject]);
        if (!state) throw new Error('The team does not exist in this Cloud database.');
        const decision = OwnerSuccession.decideRecovery(expectedOwner, subject, state);
        if (decision !== 'transfer') return decision;
        const actor = `deployment:${operator}`;
        await TeamMembership.handOver(tx, {
          teamId: team,
          from: expectedOwner,
          to: subject,
          actor,
          action: OwnerSuccession.RECOVERED,
        });
        await TeamAuditRepository.write(tx, { teamId: team, actor, action: 'owner.replaced', target: expectedOwner });
        return decision;
      },
    );
  }
}
