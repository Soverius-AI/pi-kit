import { z } from 'zod';

export const RemoteInstallableSkillNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const RemoteSkillInstallSchema = z
  .object({
    name: RemoteInstallableSkillNameSchema,
    source: z
      .string()
      .trim()
      .regex(/^(?:https:\/\/github\.com\/)?[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i)
      .transform((source) =>
        source
          .replace(/^https:\/\/github\.com\//i, '')
          .toLowerCase()
          .replace(/\.git$/, ''),
      )
      .refine((source) => !['', '.', '..'].includes(source.split('/')[1]))
      .transform((source) => `https://github.com/${source}.git`),
    commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  })
  .strict();

export const RemoteSkillInstallsSchema = z
  .array(RemoteSkillInstallSchema)
  .max(12)
  .refine((installs) => new Set(installs.map(({ name }) => name)).size === installs.length);

export type RemoteSkillInstall = z.infer<typeof RemoteSkillInstallSchema>;
