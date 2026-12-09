import { access, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ContainerWork } from './container-work';
import { HostJobExecution } from './host-job-execution';
import { JobExchange } from './job-exchange';
import { RunnerEnrollment } from './runner-enrollment';
import { RunnerEnvironment } from './runner-environment';
import { RunnerJobLoop } from './runner-job-loop';
import { RunnerProfile } from './runner-profile';
import { RunnerRelay } from './runner-relay';
import { RunnerServiceInstall } from './runner-service-install';

export type RunnerCommandDefaults = { backend: string; command: string[] };

export class RunnerCommand {
  static readonly usage = 'Usage: pi-kit runner enroll --url <origin> | run | service install';
  static readonly failureExitCode = 1;

  static async main(args: readonly string[], defaults: RunnerCommandDefaults): Promise<void> {
    try {
      await RunnerCommand.run(args, defaults);
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Runner failed.');
      process.exitCode = RunnerCommand.failureExitCode;
    }
  }

  static async run(args: readonly string[], defaults: RunnerCommandDefaults): Promise<void> {
    const { positionals, values } = parseArgs({
      args: [...args],
      allowPositionals: true,
      options: {
        config: { type: 'string' },
        url: { type: 'string' },
        pool: { type: 'string' },
        name: { type: 'string' },
        'token-file': { type: 'string' },
        'token-stdin': { type: 'boolean' },
        backend: { type: 'string' },
        once: { type: 'boolean' },
        ephemeral: { type: 'boolean' },
        workspace: { type: 'string' },
        'wait-for-work': { type: 'boolean' },
      },
    });
    const config = resolve(values.config || join(homedir(), '.config', 'pi-kit', 'runner.json'));
    const backend = resolve(values.backend || RunnerEnvironment.read('PI_KIT_RUNNER_BACKEND') || defaults.backend);
    if (positionals[0] === 'enroll') {
      await new RunnerEnrollment(config).enroll({
        url: values.url,
        pool: values.pool,
        tokenFile: values['token-file'],
        stdin: !!values['token-stdin'],
        name: values.name,
      });
    } else if (positionals[0] === 'run') {
      await RunnerCommand.claimJobs(config, !!values.once, !!values.ephemeral);
    } else if (positionals[0] === 'execute' && values.workspace) {
      await access(backend);
      await new ContainerWork(backend, resolve(values.workspace)).run(!!values['wait-for-work']);
    } else if (positionals[0] === 'service' && positionals[1] === 'install') {
      await HostJobExecution.fromEnvironment();
      await new RunnerServiceInstall(defaults.command, config).install();
    } else {
      throw new Error(RunnerCommand.usage);
    }
  }

  private static async claimJobs(config: string, once: boolean, ephemeral: boolean): Promise<void> {
    const volume = RunnerEnvironment.read('PI_KIT_RUNNER_EXECUTOR_VOLUME');
    const exchange = volume ? new JobExchange(volume) : undefined;
    try {
      if (volume && (!once || !ephemeral)) throw new Error('An executor volume requires a one-job, ephemeral runner.');
      const host = await HostJobExecution.fromEnvironment();
      const profile = await RunnerProfile.read(config);
      if (ephemeral) await unlink(config);
      await new RunnerJobLoop(new RunnerRelay(profile.origin, profile.credential), host, once).run();
    } catch (error) {
      await exchange?.close().catch((problem: NodeJS.ErrnoException) => {
        console.error(`The executor volume could not be marked as closed (${problem.code ?? problem.message}).`);
      });
      throw error;
    }
    await exchange?.close();
  }
}

export const runRunner = RunnerCommand.run;
