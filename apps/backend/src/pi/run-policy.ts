import { AsyncLocalStorage } from 'node:async_hooks';
import type { ExtensionFactory, ModelRuntime } from '@earendil-works/pi-coding-agent' with {
  'resolution-mode': 'import',
};
import { ForbiddenException } from '@nestjs/common';
import type { BackendConfig } from '../app/config';
import type { ChipResources } from '../agui/chip-expansion';
import { localAddress } from './model-providers';

type Subject = Parameters<ModelRuntime['getAuth']>[0] | string;
type Resolve = (
  subject: Subject,
  options?: Parameters<ModelRuntime['getAuth']>[1],
) => ReturnType<ModelRuntime['getAuth']>;

export interface RunCredentials {
  keys: Record<string, string>;
  localModelsDisabled?: boolean;
  refusals?: { credential: string; local: string };
}

export interface RunPolicy extends RunCredentials {
  /** A workbench room request is authorized for its enrolled host only. */
  roomHostOnly?: true;
  skillContext?: string;
  adoptDefaultModel?: boolean;
  /** A server-owned callback. A request body can never supply an executable or a grant. */
  cloudAgent?: (dataDir: string, id: string) => string | undefined;
}

export interface RunPolicySource {
  admit(active: RunPolicy | undefined, resources: () => Promise<ChipResources>): Promise<RunPolicy | undefined>;
  requiredSkillContext(resources: () => Promise<ChipResources>): Promise<string | undefined>;
}

export class RunPolicyScope {
  // The trusted loopback proxies stamp this independently of forwardedProps or the team's model policy.
  static readonly relayed = new AsyncLocalStorage<boolean>();

  static assertRoomTarget(local: boolean): void {
    if (!local && this.current()?.roomHostOnly)
      throw new ForbiddenException('Cloud room work is limited to this computer.');
  }

  static assertLocal(config: BackendConfig): void {
    if (this.relayed.getStore() || this.current())
      throw new ForbiddenException('External agents are available only on the local host.');
    this.assertExternalAgentHost(config);
  }

  static assertExternalAgentHost(config: BackendConfig): void {
    if (config.managedHost || config.cloudWorkspace || config.runnerWorkspace)
      throw new ForbiddenException('External agents are available only on the local host.');
  }

  static readonly NO_CREDENTIAL = 'This model has no credential under the run policy.';
  static readonly LOCAL_MODELS_OFF = 'The run policy has turned local models off.';
  static readonly SKILLS_SECTION = 'pi_kit_required_skills';
  private static readonly store = new AsyncLocalStorage<RunPolicy>();

  static current(): RunPolicy | undefined {
    return RunPolicyScope.store.getStore();
  }

  static run<T>(policy: RunPolicy, work: () => T): T {
    return RunPolicyScope.store.run(policy, work);
  }

  static outside<T>(work: () => T): T {
    return RunPolicyScope.store.exit(work);
  }

  static restricts(policy: RunCredentials | undefined): policy is RunCredentials {
    return !!policy && (Object.keys(policy.keys).length > 0 || !!policy.localModelsDisabled);
  }

  static credentials({ keys, localModelsDisabled, refusals }: RunCredentials): RunCredentials {
    return { keys, ...(localModelsDisabled ? { localModelsDisabled } : {}), ...(refusals ? { refusals } : {}) };
  }

  static credential(policy: RunCredentials, provider: string, local: boolean): 'policy' | 'own' | undefined {
    if (Object.hasOwn(policy.keys, provider)) return 'policy';
    if (local) return policy.localModelsDisabled ? undefined : 'own';
    return Object.keys(policy.keys).length ? undefined : 'own';
  }

  static refusal(policy: RunCredentials, local: boolean): string {
    return local
      ? (policy.refusals?.local ?? RunPolicyScope.LOCAL_MODELS_OFF)
      : (policy.refusals?.credential ?? RunPolicyScope.NO_CREDENTIAL);
  }

  static local(runtime: Pick<ModelRuntime, 'getModels'>, subject: Subject): boolean {
    if (typeof subject !== 'string') return !!localAddress(subject.baseUrl);
    const models = runtime.getModels(subject);
    return models.length > 0 && models.every((model) => !!localAddress(model.baseUrl));
  }

  static permits(policy: RunCredentials, runtime: Pick<ModelRuntime, 'getModels'>, subject: Subject): boolean {
    const provider = typeof subject === 'string' ? subject : subject.provider;
    return !!RunPolicyScope.credential(policy, provider, RunPolicyScope.local(runtime, subject));
  }

  static readonly extension: ExtensionFactory = (api) => {
    api.on('before_agent_start', (event) => {
      const context = RunPolicyScope.current()?.skillContext;
      if (context) event.systemPromptOptions.sections[RunPolicyScope.SKILLS_SECTION] = context;
      else delete event.systemPromptOptions.sections[RunPolicyScope.SKILLS_SECTION];
    });
  };

  static scopeCredentials(runtime: ModelRuntime): ModelRuntime {
    const resolve = runtime.getAuth.bind(runtime) as Resolve;
    const checkAuth = runtime.checkAuth.bind(runtime);
    runtime.getAuth = (subject: Subject, options) => {
      const policy = RunPolicyScope.current();
      if (!RunPolicyScope.restricts(policy)) return resolve(subject, options);
      const provider = typeof subject === 'string' ? subject : subject.provider;
      const local = RunPolicyScope.local(runtime, subject);
      const credential = RunPolicyScope.credential(policy, provider, local);
      if (!credential) throw new Error(RunPolicyScope.refusal(policy, local));
      return resolve(subject, credential === 'policy' ? { ...options, apiKey: policy.keys[provider] } : options);
    };
    runtime.checkAuth = async (provider, options) => {
      const policy = RunPolicyScope.current();
      if (!RunPolicyScope.restricts(policy)) return checkAuth(provider, options);
      const credential = RunPolicyScope.credential(policy, provider, RunPolicyScope.local(runtime, provider));
      if (credential !== 'policy') return credential ? checkAuth(provider, options) : undefined;
      const auth = await runtime.getAuth(provider, options);
      return auth?.auth.apiKey ? { type: 'api_key', source: 'run policy' } : undefined;
    };
    return runtime;
  }
}
