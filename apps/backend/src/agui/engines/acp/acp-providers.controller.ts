import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { acpProviderRegistry, AcpProviderStatusSchema, type AcpProviderStatus } from '@pi-kit/protocol';
import type { BackendConfig } from '../../../app/config';
import { CONFIG } from '../../../app/config.token';
import { Responds } from '../../../contract';
import { RunPolicyScope } from '../../../pi/run-policy';
import { acpExecutable } from './acp-session';

@ApiTags('settings')
@Controller('acp')
export class AcpProvidersController {
  constructor(@Inject(CONFIG) private readonly config: BackendConfig) {}

  @Get('providers')
  @ApiOperation({
    summary: 'Detect local ACP adapters',
    description:
      'Checks the host for known adapter executables without launching them, reading credentials or exposing paths.',
  })
  @Responds(AcpProviderStatusSchema, { array: true })
  list(): AcpProviderStatus[] {
    RunPolicyScope.assertLocal(this.config);
    return acpProviderRegistry.list().map((provider) => ({ id: provider.id, installed: !!acpExecutable(provider) }));
  }
}
