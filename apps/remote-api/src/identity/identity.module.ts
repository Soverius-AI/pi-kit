import { Module } from '@nestjs/common';
import { CloudConfig } from '../app/cloud-config';
import { CloudConfigModule } from '../app/cloud-config.module';
import { CloudDatabase } from '../database/cloud-database';
import { DatabaseModule } from '../database/database.module';
import { AccountDeletionsRepository } from './account-deletions.repository';
import { AccountRemovals } from './account-removals.service';
import { RemoteAccessService } from './access.service';
import { BROWSER_SESSION_STORE } from './browser-session.store';
import { CloudAccountController } from './cloud-account.controller';
import { CloudAccountsRepository } from './cloud-accounts.repository';
import { CloudAccountsService } from './cloud-accounts.service';
import { KeycloakAccounts } from './keycloak-accounts';
import { MobileSignInService } from './mobile-sign-in.service';
import { RemoteOidcController } from './oidc.controller';
import { RemoteOidcService } from './oidc.service';
import { PairingController } from './pairing.controller';
import { BrowserSessionStores } from './browser-session-stores';
import { SessionRecordsService } from './session-records.service';
import { RemotePrincipalService } from './remote-principal.service';
import { SignInService } from './sign-in.service';

@Module({
  imports: [CloudConfigModule, DatabaseModule],
  controllers: [PairingController, RemoteOidcController, CloudAccountController],
  providers: [
    RemoteAccessService,
    RemoteOidcService,
    MobileSignInService,
    SignInService,
    CloudAccountsRepository,
    CloudAccountsService,
    AccountDeletionsRepository,
    KeycloakAccounts,
    AccountRemovals,
    RemotePrincipalService,
    SessionRecordsService,
    {
      provide: BROWSER_SESSION_STORE,
      inject: [CloudConfig, CloudDatabase, SessionRecordsService],
      useFactory: BrowserSessionStores.select,
    },
  ],
  exports: [
    RemoteAccessService,
    RemoteOidcService,
    RemotePrincipalService,
    CloudAccountsService,
    AccountRemovals,
    SessionRecordsService,
  ],
})
export class IdentityModule {}
