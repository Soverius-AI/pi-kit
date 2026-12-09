import { readMigrationFiles } from 'drizzle-orm/migrator';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export type BundledMigration = { tag: string; hash: string };

export class CloudMigrations {
  private static readonly Journal = z.object({ entries: z.array(z.object({ tag: z.string() })) });

  static folder(): string {
    const folder = ['./drizzle', '../../drizzle']
      .map((path) => fileURLToPath(new URL(path, import.meta.url)))
      .find((path) => existsSync(join(path, 'meta', '_journal.json')));
    if (!folder) throw new Error('The team schema migrations are missing from this installation.');
    return folder;
  }

  static bundled(): BundledMigration[] {
    const folder = CloudMigrations.folder();
    const journal = CloudMigrations.Journal.parse(
      JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')),
    );
    return readMigrationFiles({ migrationsFolder: folder }).map(({ hash }, index) => ({
      tag: journal.entries[index].tag,
      hash,
    }));
  }
}
