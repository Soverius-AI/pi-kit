import { Inject, Injectable } from '@nestjs/common';
import { RemoteTeamIdSchema, type RemoteHostPolicyReceipt } from '@pi-kit/remote-protocol';
import { BearerToken } from '../app/bearer-token';
import { CloudProblem } from '../app/cloud-problem';
import { TeamHosts } from '../teams/team-hosts.service';

export type HostPolicyRequest = {
  version: unknown;
  skillInstalls: unknown;
  localSkills: unknown;
  directAccess: unknown;
  localModels: unknown;
  acp?: unknown;
};

@Injectable()
export class HostPolicyService {
  constructor(@Inject(TeamHosts) private readonly hosts: TeamHosts) {}

  async deliver(id: string, authorization: string | undefined, request: HostPolicyRequest) {
    const current = await this.hosts.policyFor(id, this.key(id, authorization));
    const { directAccessLocked, localModelsDisabled, acpAllowed, ...legacy } = current.policy;
    const policy = {
      ...legacy,
      ...(request.acp === '1' && acpAllowed ? { acpAllowed } : {}),
      ...(request.directAccess === '1' && directAccessLocked ? { directAccessLocked } : {}),
      ...(request.localModels === '1' && localModelsDisabled ? { localModelsDisabled } : {}),
    };
    if (request.version !== '2') return policy;
    const { revision, requiredSkills, skillInstalls } = current;
    return {
      policy,
      revision,
      ...(request.skillInstalls === '1' || request.localSkills === '1' ? { skillInstalls } : {}),
      ...(request.localSkills === '1' ? { requiredSkills } : {}),
    };
  }

  confirm(id: string, authorization: string | undefined, receipt: RemoteHostPolicyReceipt): Promise<void> {
    return this.hosts.confirmPolicy(
      id,
      this.key(id, authorization),
      receipt.revision,
      receipt.skillsInstalled,
      receipt.localSkills,
    );
  }

  private key(id: string, authorization: string | undefined): string {
    const key = BearerToken.capability(authorization);
    if (!key || !RemoteTeamIdSchema.safeParse(id).success) throw CloudProblem.unauthorized('host.key-invalid');
    return key;
  }
}
