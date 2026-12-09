import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

export class HostGateway {
  static address() {
    return networkInterfaces().docker0?.find(({ family }) => family === 'IPv4')?.address;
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
