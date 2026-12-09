import type { RemoteHostPolicyState } from '@pi-kit/remote-protocol';

export class HostPolicy {
  static label(policy: RemoteHostPolicyState | undefined): string {
    switch (policy?.state) {
      case 'applied':
        return 'cloud.teams.policy.state.applied';
      case 'stale':
        return 'cloud.teams.policy.state.stale';
      default:
        return 'cloud.teams.policy.state.unconfirmed';
    }
  }
}
