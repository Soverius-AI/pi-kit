import { execFileSync } from 'node:child_process';

export class CloudImage {
  constructor(root, project) {
    this.root = root;
    this.provided = process.env.PI_KIT_CLOUD_IMAGE;
    this.tag = this.provided || `pi-kit-cloud:verify-${project}`;
    this.built = false;
  }

  build() {
    if (this.provided) return;
    execFileSync(
      'docker',
      ['build', '--quiet', '--provenance=false', '-f', 'infra/remote/Dockerfile', '-t', this.tag, 'dist/apps'],
      { cwd: this.root, stdio: ['ignore', 'ignore', 'inherit'], timeout: 600_000 },
    );
    this.built = true;
  }

  remove() {
    if (this.built) execFileSync('docker', ['image', 'rm', '--force', this.tag], { stdio: 'ignore', timeout: 60_000 });
  }
}
