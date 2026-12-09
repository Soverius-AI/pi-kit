import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

class MigrationDrift {
  static project = fileURLToPath(new URL('..', import.meta.url));
  static kit = fileURLToPath(new URL('../../../node_modules/drizzle-kit/bin.cjs', import.meta.url));
  static migrations = join(MigrationDrift.project, 'drizzle');
  static cache = join(MigrationDrift.project, 'node_modules', '.cache');

  static run() {
    const check = MigrationDrift.kitCommand(['check']);
    if (check.status !== 0) return MigrationDrift.fail('`drizzle-kit check` rejected apps/remote-api/drizzle.', check);
    mkdirSync(MigrationDrift.cache, { recursive: true });
    const scratch = mkdtempSync(join(MigrationDrift.cache, 'migration-drift-'));
    try {
      const out = join(scratch, 'drizzle');
      const config = join(scratch, 'drizzle.config.ts');
      cpSync(MigrationDrift.migrations, out, { recursive: true });
      writeFileSync(
        config,
        [
          `import config from ${JSON.stringify(join(MigrationDrift.project, 'drizzle.config.ts'))};`,
          `export default { ...config, out: ${JSON.stringify(`./${relative(MigrationDrift.project, out)}`)} };`,
        ].join('\n'),
      );
      const generate = MigrationDrift.kitCommand(['generate', `--config=${config}`, '--name=drift']);
      const pending = readdirSync(out).filter((file) => !existsSync(join(MigrationDrift.migrations, file)));
      if (pending.length) {
        console.error('The Drizzle schema files changed without a migration. `drizzle-kit generate` would add:\n');
        for (const file of pending) console.error(readFileSync(join(out, file), 'utf8'));
        console.error('\nRun `pnpm exec nx run remote-api:db-generate --name=<change>` and commit the result.');
        process.exitCode = 1;
      } else if (generate.status !== 0 || !generate.stdout.includes('nothing to migrate')) {
        MigrationDrift.fail(
          '`drizzle-kit generate` did not finish, so the schema files could not be compared.',
          generate,
        );
      } else {
        console.log('The Drizzle schema files and apps/remote-api/drizzle agree.');
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  static kitCommand(args) {
    return spawnSync(process.execPath, [MigrationDrift.kit, ...args], {
      cwd: MigrationDrift.project,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  static fail(message, result) {
    console.error(`${message}\n\n${result.stdout}${result.stderr}`);
    process.exitCode = 1;
  }
}

MigrationDrift.run();
