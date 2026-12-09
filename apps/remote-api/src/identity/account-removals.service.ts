import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { CloudDatabase } from '../database/cloud-database';
import { AccountDeletionsRepository } from './account-deletions.repository';
import { KeycloakAccounts } from './keycloak-accounts';

@Injectable()
export class AccountRemovals implements OnApplicationBootstrap, OnModuleDestroy {
  static readonly SWEEP_MS = 60_000;
  static readonly BATCH = 20;

  private readonly logger = new Logger(AccountRemovals.name);
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;

  constructor(
    @Inject(AccountDeletionsRepository) private readonly deletions: AccountDeletionsRepository,
    @Inject(KeycloakAccounts) private readonly provider: KeycloakAccounts,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.provider.configured || !this.database.enabled) return;
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), AccountRemovals.SWEEP_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.active;
  }

  planned(subject: string): Promise<boolean> {
    return this.provider.deletes(subject);
  }

  async finish(subject: string): Promise<boolean> {
    if (!(await this.provider.delete(subject))) return false;
    await this.deletions.finish(subject);
    return true;
  }

  sweep(): Promise<void> {
    this.active ??= this.retry()
      .catch((error: unknown) =>
        this.logger.warn(
          `Pending sign-in account deletions were not retried (${error instanceof Error ? error.name : 'unknown'}).`,
        ),
      )
      .finally(() => (this.active = undefined));
    return this.active;
  }

  private async retry(): Promise<void> {
    for (const subject of await this.deletions.oldest(AccountRemovals.BATCH)) {
      if (!(await this.finish(subject))) return;
    }
  }
}
