import 'reflect-metadata';
import { CloudConfig } from './cloud-config';
import { CloudRelay } from './cloud-relay';
import { MigrateCommand } from './migrate.command';
import { RecoverOwnerCommand } from './recover-owner.command';

class Main {
  static async run(args: readonly string[]): Promise<void> {
    const config = CloudConfig.fromProcess();
    if (args.includes('--migrate')) return new MigrateCommand(config).run();
    if (args.includes('--recover-owner')) return new RecoverOwnerCommand(config, args).run();
    return new CloudRelay(config).start();
  }
}

void Main.run(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Remote service failed to start.');
  process.exitCode = 1;
});
