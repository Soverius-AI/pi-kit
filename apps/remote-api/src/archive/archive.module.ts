import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { IdentityModule } from '../identity/identity.module';
import { TeamsModule } from '../teams/teams.module';
import { SessionArchiveController } from './session-archive.controller';
import { SessionArchiveRepository } from './session-archive.repository';
import { SessionArchiveService } from './session-archive.service';

@Module({
  imports: [DatabaseModule, IdentityModule, TeamsModule],
  controllers: [SessionArchiveController],
  providers: [SessionArchiveRepository, SessionArchiveService],
})
export class ArchiveModule {}
