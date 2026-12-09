import { Module } from '@nestjs/common';
import { HostsModule } from '../hosts/hosts.module';
import { IdentityModule } from '../identity/identity.module';
import { TeamsModule } from '../teams/teams.module';
import { AccountDeletionController } from './account-deletion.controller';
import { AccountDeletionService } from './account-deletion.service';

@Module({
  imports: [IdentityModule, TeamsModule, HostsModule],
  controllers: [AccountDeletionController],
  providers: [AccountDeletionService],
})
export class AccountsModule {}
