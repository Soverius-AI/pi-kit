import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { connect, createServer, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

export class HostGateway {
  static address() {
    const address = networkInterfaces().docker0?.find(({ family }) => family === 'IPv4')?.address;
    if (address || !existsSync('/sys/class/net/docker0')) return address;

    // Node omits idle Linux bridges. The installer uses a Compose network, so docker0 can stay down.
    const config = execFileSync('docker', ['network', 'inspect', 'bridge', '--format', '{{json .IPAM.Config}}'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const gateway = JSON.parse(config).find(({ Gateway }) => isIPv4(Gateway))?.Gateway;
    if (!gateway) throw new Error('The Docker bridge has no IPv4 gateway for the workspace installer test.');
    console.info(`Using Docker’s configured gateway ${gateway} for the idle docker0 bridge.`);
    return gateway;
  }

  static async forward(port) {
    const address = HostGateway.address();
    if (!address) return undefined;
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), address, String(port)], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => {
        throw new Error(`Could not offer port ${port} to containers on ${address}.`);
      }),
    ]);
    return child;
  }

  static listen(address, port) {
    createServer((inbound) => {
      const outbound = connect(port, '127.0.0.1');
      inbound.pipe(outbound).pipe(inbound);
      inbound.on('error', () => outbound.destroy());
      outbound.on('error', () => inbound.destroy());
    }).listen(port, address, () => console.log('ready'));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) HostGateway.listen(process.argv[2], Number(process.argv[3]));
