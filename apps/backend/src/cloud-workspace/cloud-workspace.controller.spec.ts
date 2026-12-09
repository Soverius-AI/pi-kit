import { ConflictException } from '@nestjs/common';
import type { RemoteWorkspaceSettingsCommand } from '@pi-kit/remote-protocol';
import { RemoteWorkspaceSettingsReplySchema } from '@pi-kit/remote-protocol';
import { describe, expect, it } from 'vitest';
import { CloudRefusal } from '../cloud-host/cloud-refusal';
import { CloudWorkspaceController } from './cloud-workspace.controller';
import type { CloudWorkspaceService } from './cloud-workspace.service';
import type { WorkspaceCheckoutService } from './workspace-checkout.service';
import type { WorkspaceConfigurationService } from './workspace-configuration.service';

class Settings {
  static readonly command: RemoteWorkspaceSettingsCommand = {
    type: 'workspaceSettings',
    scope: 'a'.repeat(64),
    input: { action: 'localRuntimeStatus' },
  };

  static async failing(error: unknown) {
    const configuration = {
      execute: async () => {
        throw error;
      },
    } as unknown as WorkspaceConfigurationService;
    const controller = new CloudWorkspaceController(
      {} as CloudWorkspaceService,
      {} as WorkspaceCheckoutService,
      configuration,
    );
    return RemoteWorkspaceSettingsReplySchema.parse(await controller.configure({ command: Settings.command }));
  }
}

describe('CloudWorkspaceController.configure', () => {
  it('answers a coded refusal as a failure with its sentence and its code', async () => {
    const refusal = CloudRefusal.conflict('host.local-models-off', 'The team has turned local models off.');
    await expect(Settings.failing(refusal)).resolves.toEqual({
      status: 'workspaceSettings',
      result: { kind: 'failure', message: 'The team has turned local models off.', code: 'host.local-models-off' },
    });
  });

  it('answers any other error as a failure with its sentence alone', async () => {
    const taken = await Settings.failing(new ConflictException('That provider name is taken. Choose another name.'));
    expect(JSON.parse(JSON.stringify(taken))).toEqual({
      status: 'workspaceSettings',
      result: { kind: 'failure', message: 'That provider name is taken. Choose another name.' },
    });
    await expect(Settings.failing('unreadable')).resolves.toMatchObject({
      result: { kind: 'failure', message: 'The workspace could not apply the request.' },
    });
  });
});
