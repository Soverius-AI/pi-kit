import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { parseCloudOrigin, RunnerIdentity } from '@pi-kit/remote-protocol';

const profileSchema = RunnerIdentity.extend({
  origin: z.string().refine((value) => parseCloudOrigin(value) === value),
});

export class RunnerProfile {
  static async read(file: string): Promise<z.infer<typeof profileSchema>> {
    return profileSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  }
}
