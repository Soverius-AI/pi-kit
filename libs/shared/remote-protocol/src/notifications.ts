import { z } from 'zod';

export const RemoteNotificationDeviceSchema = z.discriminatedUnion('platform', [
  z.object({ platform: z.literal('ios'), token: z.string().regex(/^(?:[a-f0-9]{2}){16,128}$/i) }).strict(),
  z
    .object({
      platform: z.literal('android'),
      token: z
        .string()
        .min(20)
        .max(4096)
        .regex(/^[A-Za-z0-9_:-]+$/),
    })
    .strict(),
]);

export const RemoteNotificationTargetSchema = z.object({
  type: z.literal('pi-kit.session-attention'),
  origin: z.url({ protocol: /^https$/ }),
  team: z.uuid().optional(),
  host: z.union([z.uuid(), z.literal('personal')]),
  thread: z.string().min(1).max(128),
});

export type RemoteNotificationDevice = z.infer<typeof RemoteNotificationDeviceSchema>;
export type RemoteNotificationTarget = z.infer<typeof RemoteNotificationTargetSchema>;
