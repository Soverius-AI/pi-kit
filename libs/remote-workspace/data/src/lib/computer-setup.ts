import type { RemoteFleetHost } from '@pi-kit/remote-protocol';

export type ComputerMode = 'desktop' | 'headless' | 'docker' | 'connector' | 'docker-manual';
export type ComputerSetupStep = 'where' | 'connect' | 'models' | 'project' | 'start';
export type ComputerExtension = 'models' | 'project' | 'skills';
export type ComputerState = { connected: boolean; hasModel: boolean | undefined; hasProject: boolean };
export type ComputerStepState = { id: ComputerSetupStep; state: 'done' | 'now' | 'todo'; reachable: boolean };

export class ComputerSetup {
  static readonly steps: readonly ComputerSetupStep[] = ['where', 'connect', 'models', 'project', 'start'];
  static readonly modes: readonly ComputerMode[] = ['desktop', 'headless', 'docker', 'connector', 'docker-manual'];
  static readonly guidedModes: readonly ComputerMode[] = ['desktop', 'headless', 'docker'];

  static usesSetupCode(mode: ComputerMode): boolean {
    return ComputerSetup.guidedModes.includes(mode);
  }

  static suggestName(base: string, taken: readonly string[]): string {
    const names = new Set(taken.map((name) => name.trim().toLowerCase()));
    const stem = base.trim().slice(0, 74);
    if (!names.has(stem.toLowerCase())) return stem;
    let number = 2;
    while (names.has(`${stem} ${number}`.toLowerCase())) number++;
    return `${stem} ${number}`;
  }

  static nextName(name: string, taken: readonly string[]): string {
    const stem = name.trim().replace(/\s+\d+$/, '') || name.trim();
    return ComputerSetup.suggestName(stem, [...taken, stem]);
  }

  static state(remote: RemoteFleetHost | undefined, hasModel: boolean | undefined): ComputerState {
    return {
      connected: !!remote?.connected,
      hasModel,
      hasProject: !!remote?.hasWorkbenchProjects || !!remote?.workspace?.projects.length,
    };
  }

  static firstMissing(state: ComputerState): ComputerSetupStep {
    if (!state.connected) return 'connect';
    if (state.hasModel === false) return 'models';
    if (!state.hasProject) return 'project';
    return 'start';
  }

  static resume(state: ComputerState, known: boolean, requested?: ComputerSetupStep): ComputerSetupStep {
    if (!state.connected) return known ? 'connect' : 'where';
    return requested && requested !== 'where' && requested !== 'connect'
      ? requested
      : ComputerSetup.firstMissing(state);
  }

  static needsFinish(remote: RemoteFleetHost, hasModel: boolean | undefined): boolean {
    if (!remote.connected || remote.canControl === false || !remote.workspace?.canConfigure) return false;
    return (
      (hasModel === false && !remote.workspace.acpAgents?.length) || !ComputerSetup.state(remote, hasModel).hasProject
    );
  }

  static progress(state: ComputerState, current: ComputerSetupStep, enrolled: boolean): ComputerStepState[] {
    const done: Record<ComputerSetupStep, boolean> = {
      where: enrolled || state.connected,
      connect: state.connected,
      models: state.connected && state.hasModel === true,
      project: state.connected && state.hasProject,
      start: false,
    };
    return ComputerSetup.steps.map((id) => ({
      id,
      state: id === current ? 'now' : done[id] ? 'done' : 'todo',
      reachable:
        id === 'where' || id === 'connect' ? !state.connected && (id === 'where' || enrolled) : state.connected,
    }));
  }
}
