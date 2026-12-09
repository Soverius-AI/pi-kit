import { ConflictException, Injectable } from '@nestjs/common';
import { localProviderId } from '@pi-kit/protocol';
import type { WorkspaceSettingsInput, WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { PiConfigService } from '../pi/pi-config.service';
import { SetupService } from '../setup/setup.service';
import { LocalServerAddress } from './local-server-address';

type LocalServerInput = Extract<WorkspaceSettingsInput, { action: 'localServerTest' | 'localServerSave' }>;

@Injectable()
export class WorkspaceLocalServer {
  static readonly maxModels = 200;
  static readonly modelLength = 200;

  constructor(
    private readonly setup: SetupService,
    private readonly pi: PiConfigService,
  ) {}

  async execute(input: LocalServerInput): Promise<WorkspaceSettingsResult> {
    const baseUrl = LocalServerAddress.accept(input.baseUrl);
    const tested = await this.setup.testLocal(baseUrl);
    if (input.action === 'localServerTest')
      return {
        kind: 'localServerTest',
        ok: tested.ok,
        ...(tested.kind ? { server: tested.kind } : {}),
        baseUrl: tested.baseUrl.slice(0, 500),
        models: tested.models
          .filter((id) => id.length > 0 && id.length <= WorkspaceLocalServer.modelLength)
          .slice(0, WorkspaceLocalServer.maxModels),
        ...(tested.error ? { error: tested.error.slice(0, 300) } : {}),
      };
    const provider = input.provider ?? localProviderId(tested.kind);
    if ((await this.pi.providerLocality(provider)) === 'remote')
      throw new ConflictException('That provider name is taken. Choose another name.');
    const saved = await this.setup.saveLocal({ provider, baseUrl, models: input.models });
    return { kind: 'localServerSaved', provider: saved.provider.slice(0, 40), models: saved.models };
  }
}
