import type { Models } from '@earendil-works/pi-ai';
import { type RunCredentials, RunPolicyScope } from '../pi/run-policy';

export class AgentRunPolicies {
  static readonly ENDED =
    'The run policy this agent started under ended with the backend. Stop it and start a new one.';
  static readonly OUTSIDE = 'This agent was started outside the run policy. Start a new one.';
  private readonly agents = new Map<string, string>();
  private readonly policies = new Map<string, RunCredentials>();
  private readonly ended = new Set<string>();

  bind(agentId: string, session: string, policy: RunCredentials): void {
    this.agents.set(session, agentId);
    this.policies.set(agentId, policy);
  }

  end(agentId: string, session: string): void {
    this.agents.set(session, agentId);
    this.ended.add(agentId);
  }

  forget(agentId: string): void {
    this.policies.delete(agentId);
    this.ended.delete(agentId);
    for (const [session, agent] of this.agents) if (agent === agentId) this.agents.delete(session);
  }

  of(agentId: string): RunCredentials | undefined {
    return this.policies.get(agentId);
  }

  lost(agentId: string): boolean {
    return this.ended.has(agentId);
  }

  scope<T>(agentId: string, work: () => T): T {
    if (this.ended.has(agentId)) throw new Error(AgentRunPolicies.ENDED);
    const policy = this.policies.get(agentId);
    return policy ? RunPolicyScope.run(policy, work) : RunPolicyScope.outside(work);
  }

  models(models: Models): Models {
    return new Proxy(models, {
      get: (target, key) => {
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]): unknown => {
          const call = (): unknown => Reflect.apply(value, target, args);
          const agentId = this.requester(args);
          return agentId ? this.scope(agentId, call) : RunPolicyScope.outside(call);
        };
      },
    });
  }

  private requester(args: readonly unknown[]): string | undefined {
    for (const arg of args) {
      if (!arg || typeof arg !== 'object' || !('sessionId' in arg) || typeof arg.sessionId !== 'string') continue;
      const agentId = this.agents.get(arg.sessionId);
      if (agentId) return agentId;
    }
    return undefined;
  }
}
