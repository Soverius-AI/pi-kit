import { Inject, Injectable } from '@nestjs/common';
import { cloudAcpSelection, localAcpAgent } from '@pi-kit/service-host';
import { acpExecutable } from '../agui/engines/acp/acp-process';
import type { ModelList } from '@pi-kit/protocol';
import type { RemoteRequiredSkills, RemoteTeamPolicy } from '@pi-kit/remote-protocol';
import type { ChipResources } from '../agui/chip-expansion';
import { PiSessionService } from '../pi/pi-session.service';
import { type RunCredentials, type RunPolicy, RunPolicyScope, type RunPolicySource } from '../pi/run-policy';
import { CloudHostPolicy } from './cloud-host-policy.service';
import { CloudLink } from './cloud-link';
import { CloudSkills } from './cloud-skills.service';

@Injectable()
export class CloudRunPolicy implements RunPolicySource {
  static readonly NO_TEAM_CREDENTIAL = 'This model has no credential in the active team policy.';
  static readonly LOCAL_MODELS_OFF = 'The team has turned local models off.';
  private static readonly refusals = {
    credential: CloudRunPolicy.NO_TEAM_CREDENTIAL,
    local: CloudRunPolicy.LOCAL_MODELS_OFF,
  };
  private readonly required = new WeakMap<RunPolicy, RemoteRequiredSkills>();

  constructor(
    @Inject(CloudLink) private readonly link: Pick<CloudLink, 'current'>,
    private readonly host: CloudHostPolicy,
    private readonly skills: CloudSkills,
    sessions: PiSessionService,
  ) {
    sessions.usePolicySource(this);
  }

  get localModelsDisabled(): boolean {
    return !!this.host.localModelsDisabled;
  }

  credentials({ keys }: Pick<RemoteTeamPolicy, 'keys'>): RunCredentials {
    return RunPolicyScope.credentials({
      keys,
      localModelsDisabled: this.localModelsDisabled,
      refusals: CloudRunPolicy.refusals,
    });
  }

  agents(dataDir: string) {
    const status = this.host.status;
    const host = this.link.current.host;
    if (
      !host ||
      !this.link.current.workspace ||
      status?.sync !== 'current' ||
      !status.policy.acpAllowed ||
      status.requiredSkills?.length !== 0
    )
      return [];
    const configured = new Set((process.env['PI_KIT_CLOUD_ACP_AGENTS'] ?? '').split(',').map((id) => id.trim()));
    return cloudAcpSelection(dataDir, host.id).flatMap(({ id, name, enabled }) => {
      if (!enabled && !configured.has(id)) return [];
      const provider = localAcpAgent(dataDir, id);
      return provider && acpExecutable(provider) ? [{ id, name }] : [];
    });
  }

  run<T>({ keys, acpAllowed, ...skills }: RemoteTeamPolicy, work: () => T, roomHostOnly = false): T {
    const policy: RunPolicy = { ...this.credentials({ keys }), adoptDefaultModel: !!this.link.current.workspace };
    if (roomHostOnly) policy.roomHostOnly = true;
    const host = this.link.current.host;
    if (host && acpAllowed && !skills.requiredSkills.length && !skills.skillInstalls?.length) {
      policy.cloudAgent = (dataDir, id) =>
        this.link.current.host?.id === host.id && this.agents(dataDir).some((a) => a.id === id) ? host.id : undefined;
    }
    this.required.set(policy, skills);
    return RunPolicyScope.run(policy, work);
  }

  permits(policy: Pick<RemoteTeamPolicy, 'keys'>, list: Pick<ModelList, 'providers'>, provider: string): boolean {
    const credentials = this.credentials(policy);
    if (!RunPolicyScope.restricts(credentials)) return true;
    const local = list.providers.some(({ id, kind }) => id === provider && kind === 'local');
    return !!RunPolicyScope.credential(credentials, provider, local);
  }

  catalog(policy: Pick<RemoteTeamPolicy, 'keys'>, list: ModelList): ModelList {
    const usable = (provider: string) => this.permits(policy, list, provider);
    return {
      ...list,
      models: list.models.filter((model) => usable(model.provider)),
      providers: list.providers.filter((provider) => usable(provider.id)),
      pinned: list.pinned.filter((model) => usable(model.provider)),
      current: list.current && usable(list.current.provider) ? list.current : null,
    };
  }

  async admit(active: RunPolicy | undefined, resources: () => Promise<ChipResources>): Promise<RunPolicy | undefined> {
    await this.host.ready;
    const skills = active ? this.required.get(active) : this.host.localSkills();
    const skillContext = skills?.requiredSkills.length ? await this.skills.context(skills, resources) : undefined;
    if (active) return skills ? { ...active, skillContext } : active;
    return skillContext ? { keys: {}, skillContext } : undefined;
  }

  async requiredSkillContext(resources: () => Promise<ChipResources>): Promise<string | undefined> {
    await this.host.ready;
    const skills = this.host.localSkills();
    return skills?.requiredSkills.length ? this.skills.context(skills, resources) : undefined;
  }
}
