import type { Sql } from 'postgres';
import type { DatabaseLogin } from '../app/cloud-config';
import { CloudDatabase } from './cloud-database';

export class RelayLease {
  static readonly LOCK = 868390925;
  private static readonly HEARTBEAT_MS = 3000;
  private static readonly TIMEOUT_MS = 2500;

  private readonly session: Sql;
  private owned = false;
  private closed = false;
  private heartbeat?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;

  private constructor(
    login: DatabaseLogin,
    private readonly lost: () => void,
  ) {
    this.session = CloudDatabase.open(login, {
      max: 1,
      idle_timeout: 0,
      max_lifetime: null,
      onclose: () => this.lose(),
      connection: { application_name: 'pi-kit-cloud-relay-lease' },
    });
  }

  static async acquire(login: DatabaseLogin, lost: () => void): Promise<RelayLease> {
    const lease = new RelayLease(login, lost);
    try {
      const [held] = await lease.session<{ owned: boolean }[]>`
        select pg_try_advisory_lock(${RelayLease.LOCK}) as owned
      `;
      if (!held?.owned) throw new Error('Another active Cloud relay already owns this team database.');
      lease.owned = true;
      lease.schedule();
      return lease;
    } catch (error) {
      await lease.release();
      throw error;
    }
  }

  isOwned(): boolean {
    return this.owned;
  }

  async release(): Promise<void> {
    this.closed = true;
    this.owned = false;
    clearTimeout(this.heartbeat);
    clearTimeout(this.deadline);
    await this.session.end({ timeout: 1 });
  }

  private schedule(): void {
    this.heartbeat = setTimeout(() => void this.pulse(), RelayLease.HEARTBEAT_MS).unref();
  }

  private lose(): void {
    if (!this.owned || this.closed) return;
    this.owned = false;
    clearTimeout(this.heartbeat);
    clearTimeout(this.deadline);
    this.lost();
  }

  private async pulse(): Promise<void> {
    if (!this.owned) return;
    this.deadline = setTimeout(() => this.lose(), RelayLease.TIMEOUT_MS).unref();
    try {
      await this.session`select 1`;
    } catch {
      this.lose();
    } finally {
      clearTimeout(this.deadline);
      if (this.owned) this.schedule();
    }
  }
}
