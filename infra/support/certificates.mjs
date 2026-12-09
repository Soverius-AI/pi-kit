import { execFileSync } from 'node:child_process';

export class Certificates {
  static selfSigned({ key, cert, commonName, altNames = [] }) {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        key,
        '-out',
        cert,
        '-days',
        '1',
        '-subj',
        `/CN=${commonName}`,
        ...(altNames.length ? ['-addext', `subjectAltName=${altNames.join(',')}`] : []),
      ],
      { stdio: 'ignore', timeout: 60_000 },
    );
  }
}
