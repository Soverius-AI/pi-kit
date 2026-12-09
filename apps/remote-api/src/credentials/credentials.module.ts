import { Module } from '@nestjs/common';
import { CloudConfigModule } from '../app/cloud-config.module';
import { DatabaseModule } from '../database/database.module';
import { IdentityModule } from '../identity/identity.module';
import { TeamsModule } from '../teams/teams.module';
import { GitCredentialRepository } from './git-credential.repository';
import { GitCredentialsController } from './git-credentials.controller';
import { GitCredentialsService } from './git-credentials.service';

@Module({
  imports: [CloudConfigModule, DatabaseModule, IdentityModule, TeamsModule],
  controllers: [GitCredentialsController],
  providers: [GitCredentialRepository, GitCredentialsService],
  exports: [GitCredentialsService],
})
export class CredentialsModule {}
