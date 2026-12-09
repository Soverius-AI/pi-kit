export class RunnerEnvironment {
  static readonly names = [
    'PATH',
    'NODE_EXTRA_CA_CERTS',
    'GIT_SSL_CAINFO',
    'SSL_CERT_FILE',
    'SystemRoot',
    'PI_KIT_RUNNER_AGENT_CONFIG',
    'PI_KIT_RUNNER_PROVIDER',
    'PI_KIT_RUNNER_GIT_TOKEN_FILE',
    'PI_KIT_RUNNER_GIT_TOKEN_REPOSITORY',
    'PI_KIT_RUNNER_EXECUTOR_IMAGE',
    'PI_KIT_RUNNER_EXECUTOR_NETWORK',
    'PI_KIT_RUNNER_EXECUTOR_SCRATCH_VOLUME',
    'PI_KIT_RUNNER_EXECUTOR_VOLUME',
    'PI_KIT_RUNNER_BACKEND',
    'PI_KIT_RUNNER_DEBUG',
  ] as const;

  static get debug(): boolean {
    return RunnerEnvironment.read('PI_KIT_RUNNER_DEBUG') === '1';
  }

  static read(name: (typeof RunnerEnvironment.names)[number]): string | undefined {
    return process.env[name];
  }
}
