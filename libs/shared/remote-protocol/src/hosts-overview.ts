import * as z from 'zod';
import { CloudOrigin } from './cloud-origin';
import { RemoteCapabilityTokenSchema, RemoteDigestSchema } from './primitives';
import { RemoteWorkspaceSetupSchema } from './workspace-session';

export const RemoteThreadSchema = z.object({
  id: z.string().min(1).max(128),
  title: z.string().max(120),
  project: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[^/\\]+$/)
    .optional(),
  activity: z.enum(['idle', 'running', 'waiting']),
  attentionId: RemoteDigestSchema.optional(),
  /**
   * Set only for threads a local ACP agent runs on the host. Cloud may read, stop, archive and
   * answer approvals. Only enrolled sessions with explicit permission may receive Cloud prompts.
   */
  localEngine: z.literal('acp').optional(),
  cloudAcp: z.literal(true).optional(),
});
export const RemoteOverviewSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('offline') }),
  z.object({
    state: z.literal('online'),
    threads: z.array(RemoteThreadSchema),
    archivedThreads: z.array(RemoteThreadSchema).optional(),
    canControl: z.boolean().optional(),
    canReportSessionActivity: z.literal(true).optional(),
    canTransferSessions: z.literal(true).optional(),
    canStreamChat: z.literal(true).optional(),
    canUseDesktopChat: z.literal(true).optional(),
    canOpenWorkbench: z.literal(true).optional(),
    canDeleteThreads: z.literal(true).optional(),
    workspace: RemoteWorkspaceSetupSchema.optional(),
  }),
]);

export const RemoteConnectorFrameSchema = z.discriminatedUnion('type', [
  z.object({ version: z.literal(1), type: z.literal('pairing'), digest: RemoteDigestSchema }),
  z.object({ version: z.literal(1), type: z.literal('overview'), overview: RemoteOverviewSchema }),
]);

export type RemoteThread = z.infer<typeof RemoteThreadSchema>;
export type RemoteOverview = z.infer<typeof RemoteOverviewSchema>;
export type RemoteConnectorFrame = z.infer<typeof RemoteConnectorFrameSchema>;

export const CloudHostLinkSchema = z.object({
  origin: z.string().refine((value) => CloudOrigin.parse(value) === value),
  id: z.uuid(),
});
export type CloudHostLink = z.infer<typeof CloudHostLinkSchema>;
export const CloudHostLinkSetupSchema = CloudHostLinkSchema.omit({ id: true })
  .extend({ code: RemoteCapabilityTokenSchema })
  .strict();
export type CloudHostLinkSetup = z.infer<typeof CloudHostLinkSetupSchema>;

export class CloudHostSetupLink {
  private static readonly path = '/setup/desktop';

  static format(setup: CloudHostLinkSetup): string {
    const { origin, code } = CloudHostLinkSetupSchema.parse(setup);
    return `${origin}${this.path}#${code}`;
  }

  static parse(value: string): CloudHostLinkSetup | undefined {
    try {
      const url = new URL(value.trim());
      if (url.pathname !== this.path || url.search || url.username || url.password) return undefined;
      const result = CloudHostLinkSetupSchema.safeParse({ origin: url.origin, code: url.hash.slice(1) });
      return result.success && url.protocol === 'https:' ? result.data : undefined;
    } catch {
      return undefined;
    }
  }
}
