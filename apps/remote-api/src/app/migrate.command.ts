import { CloudMigrations } from '../database/cloud-migrations';
import { CloudMigrator } from '../database/cloud-migrator';
import type { CloudConfig } from './cloud-config';

export class MigrateCommand {
  constructor(private readonly config: CloudConfig) {}

  async run(): Promise<void> {
    const applied = await CloudMigrator.run(
      this.config.migrationDatabase,
      this.config.issuer,
      this.config.runtimeDatabaseRole,
    );
    const version = CloudMigrations.bundled().length;
    console.log(
      applied.length
        ? `Applied team schema migrations: ${applied.join(', ')}; now at version ${version}.`
        : `Team schema already at version ${version}.`,
    );
  }
}
