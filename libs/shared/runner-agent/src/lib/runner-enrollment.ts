import { randomBytes, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { z } from 'zod';
import { parseCloudOrigin, RemoteCapabilityTokenSchema } from '@pi-kit/remote-protocol';
import { RunnerRelay } from './runner-relay';

const pendingSchema = z.object({
  origin: z.string(),
  pool: z.string().optional(),
  installation: z.uuid(),
  credential: RemoteCapabilityTokenSchema,
});

export type RunnerEnrollmentInput = {
  url: string | undefined;
  pool: string | undefined;
  tokenFile: string | undefined;
  stdin: boolean;
  name: string | undefined;
};

export class RunnerEnrollment {
  static readonly nameLimit = 80;
  static readonly agentVersion = '1';

  constructor(private readonly config: string) {}

  async enroll(input: RunnerEnrollmentInput): Promise<void> {
    const { pool } = input;
    const origin = parseCloudOrigin(input.url);
    if (!origin) throw new Error('Provide the Cloud HTTPS origin with --url.');
    if (pool && !z.uuid().safeParse(pool).success) throw new Error('The runner group ID is invalid.');
    await access(this.config).then(
      () => {
        throw new Error('This runner profile is already enrolled.');
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      },
    );
    const grant = RemoteCapabilityTokenSchema.safeParse(await RunnerEnrollment.readGrant(input.tokenFile, input.stdin));
    if (!grant.success) throw new Error('The enrollment token has an invalid format.');
    await mkdir(dirname(this.config), { recursive: true, mode: 0o700 });
    const pendingFile = this.config + '.enrolling';
    let pending: z.infer<typeof pendingSchema> = {
      origin,
      pool,
      installation: randomUUID(),
      credential: randomBytes(32).toString('base64url'),
    };
    try {
      await writeFile(pendingFile, JSON.stringify(pending), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const saved = pendingSchema.parse(JSON.parse(await readFile(pendingFile, 'utf8')));
      if (saved.origin !== origin || saved.pool !== pool)
        throw new Error('A different Cloud enrollment is pending for this runner profile.', { cause: error });
      pending = saved;
    }
    const identity = await new RunnerRelay(origin, grant.data).enroll(pool, {
      name: (input.name || hostname()).slice(0, RunnerEnrollment.nameLimit),
      platform: process.platform,
      arch: process.arch,
      installation: pending.installation,
      credential: pending.credential,
      version: RunnerEnrollment.agentVersion,
    });
    if (identity.credential !== pending.credential) throw new Error('Cloud returned a mismatched runner identity.');
    await writeFile(this.config, JSON.stringify({ origin, ...identity }), { mode: 0o600, flag: 'wx' });
    await unlink(pendingFile);
    console.log(`Enrolled runner ${identity.id}.`);
  }

  private static async readGrant(tokenFile: string | undefined, stdin: boolean): Promise<string> {
    if (tokenFile) return (await readFile(tokenFile, 'utf8')).trim();
    if (!process.stdin.isTTY && !stdin) throw new Error('Provide --token-file or --token-stdin.');
    const muted = new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    });
    if (process.stdin.isTTY) process.stderr.write('Enrollment token: ');
    const lines = createInterface({
      input: process.stdin,
      output: muted,
      terminal: process.stdin.isTTY ?? false,
      historySize: 0,
    });
    try {
      if (stdin && !process.stdin.isTTY) {
        for await (const line of lines) return line.trim();
        throw new Error('No enrollment token was provided.');
      }
      return (await lines.question('')).trim();
    } finally {
      lines.close();
      if (process.stdin.isTTY) process.stderr.write('\n');
    }
  }
}
