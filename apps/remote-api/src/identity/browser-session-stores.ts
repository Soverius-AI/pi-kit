import type { CloudConfig } from '../app/cloud-config';
import type { CloudDatabase } from '../database/cloud-database';
import { VolatileBrowserSessionStore, type BrowserSessionStore } from './browser-session.store';
import { PostgresBrowserSessionStore } from './postgres-browser-session.store';
import type { SessionRecordsService } from './session-records.service';

export class BrowserSessionStores {
  static select(config: CloudConfig, database: CloudDatabase, records: SessionRecordsService): BrowserSessionStore {
    return config.teamDatabaseConfigured
      ? new PostgresBrowserSessionStore(database, records)
      : new VolatileBrowserSessionStore();
  }
}
