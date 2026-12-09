import { join } from 'node:path';
import { RunnerCommand } from '@pi-kit/runner-agent';

void RunnerCommand.main(process.argv.slice(2), {
  backend: join(__dirname, '../backend/main.js'),
  command: [process.execPath, __filename],
});
