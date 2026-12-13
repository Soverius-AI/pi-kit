import { Module } from '@nestjs/common';
import { ModelCatalogs } from './model-catalog';
import { PiConfigService } from './pi-config.service';
import { PiUpdateService } from './pi-update.service';
import { PiPluginService } from './pi-plugin.service';
import { PiSessionService } from './pi-session.service';
import { ResourcesService } from './resources.service';
import { DbModule } from '../db/db.module';
import { ThreadProtectionService } from './thread-protection.service';
import { TrustService } from './trust.service';

/**
 * Shared Pi services. Setup registers the LiteLLM catalog through ModelCatalogs.
 */
@Module({
  imports: [DbModule],
  providers: [
    ThreadProtectionService,
    ModelCatalogs,
    PiPluginService,
    TrustService,
    PiSessionService,
    PiConfigService,
    PiUpdateService,
    ResourcesService,
  ],
  exports: [
    ThreadProtectionService,
    ModelCatalogs,
    PiPluginService,
    PiSessionService,
    PiConfigService,
    TrustService,
    PiUpdateService,
    ResourcesService,
  ],
})
export class PiModule {}
