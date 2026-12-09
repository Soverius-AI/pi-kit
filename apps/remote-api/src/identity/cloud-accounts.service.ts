import { Inject, Injectable } from '@nestjs/common';
import type { CloudLocale } from '@pi-kit/remote-protocol';
import type { CloudTransaction } from '../database/cloud-database';
import { CloudAccountsRepository, type AccountProfile, type AccountRemoval } from './cloud-accounts.repository';

@Injectable()
export class CloudAccountsService {
  private static readonly UNIQUE_VIOLATION = '23505';

  constructor(@Inject(CloudAccountsRepository) private readonly accounts: CloudAccountsRepository) {}

  async bind(subject: string, email: string, name: string | null): Promise<boolean> {
    try {
      await this.accounts.save(subject, email, name);
      return true;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === CloudAccountsService.UNIQUE_VIOLATION)
        return false;
      throw error;
    }
  }

  async matchesVerifiedEmail(subject: string, email: string | undefined): Promise<boolean> {
    return !!email && (await this.accounts.matchesVerifiedEmail(subject, email));
  }

  remove(subject: string, teams: readonly string[], identityPending: boolean): Promise<AccountRemoval> {
    return this.accounts.remove(subject, teams, identityPending);
  }

  profiles(subjects: readonly string[]): Promise<AccountProfile[]> {
    return this.accounts.profiles(subjects);
  }

  setLocale(subject: string, locale: CloudLocale): Promise<void> {
    return this.accounts.setLocale(subject, locale);
  }

  locales(subjects: readonly string[], tx?: CloudTransaction): Promise<Map<string, CloudLocale>> {
    return this.accounts.locales(subjects, tx);
  }

  subjectForEmail(email: string, tx?: CloudTransaction): Promise<string | undefined> {
    return this.accounts.subjectForEmail(email, tx);
  }

  lockEmail(tx: CloudTransaction, subject: string, strength: 'share' | 'update'): Promise<string | undefined> {
    return this.accounts.lockEmail(tx, subject, strength);
  }
}
