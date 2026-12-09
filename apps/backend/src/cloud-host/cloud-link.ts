import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  DEFAULT_WORKSPACE_GIT_ORIGIN,
  parseCloudOrigin,
  RemoteCapabilityTokenSchema,
  RemoteTeamIdSchema,
} from '@pi-kit/remote-protocol';
import { z } from 'zod';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { DesktopBridge } from '../desktop/desktop-bridge';

export interface CloudLinkState {
  readonly host?: { origin: string; id: string; key: string };
  readonly workspace?: { projects: string[]; gitOrigin?: string };
  readonly workspaceRoot?: string;
}
export type CloudLinkListener = (next: CloudLinkState, previous: CloudLinkState) => void;
type CloudLinkConfig = Pick<BackendConfig, 'managedHost' | 'cloudWorkspace' | 'workspaceRoot' | 'runnerWorkspace'>;

@Injectable()
export class CloudLink implements OnModuleInit, OnModuleDestroy {
  static readonly REQUEST = 'cloud-link';
  static readonly EVENT = 'cloud-link-event';
  static readonly answerDeadlineMs = 2000;
  private static readonly hostSchema = z.object({
    origin: z.string().refine((value) => parseCloudOrigin(value) === value),
    id: RemoteTeamIdSchema,
    key: RemoteCapabilityTokenSchema,
  });
  private static readonly hostLinkSchema = CloudLink.hostSchema.extend({ workspaceRoot: z.string().min(1) }).nullable();

  readonly runnerWorkspace?: string;
  readonly ready: Promise<void>;
  private readonly logger = new Logger(CloudLink.name);
  private readonly configured: CloudLinkState;
  private readonly listeners = new Set<CloudLinkListener>();
  private readonly unsubscribe: () => void;
  private state: CloudLinkState;

  constructor(
    @Inject(CONFIG) config: CloudLinkConfig,
    private readonly desktop: DesktopBridge,
  ) {
    this.configured = CloudLink.fromEnvironment(config);
    this.state = this.configured;
    this.runnerWorkspace = config.runnerWorkspace;
    this.unsubscribe = desktop.onHostEvent(CloudLink.EVENT, (event) => this.fromHost(event['link'] ?? null));
    this.ready = this.firstAnswer();
  }

  private static fromEnvironment(config: CloudLinkConfig): CloudLinkState {
    const host = config.managedHost
      ? CloudLink.hostSchema.safeParse({ ...config.managedHost, origin: parseCloudOrigin(config.managedHost.origin) })
      : undefined;
    if (host && !host.success) throw new Error('Invalid pi-kit Cloud host enrollment.');
    return {
      host: host?.data,
      workspace: config.cloudWorkspace && {
        projects: config.cloudWorkspace.projects,
        gitOrigin: parseCloudOrigin(config.cloudWorkspace.gitOrigin ?? DEFAULT_WORKSPACE_GIT_ORIGIN),
      },
      workspaceRoot: config.workspaceRoot,
    };
  }

  get current(): CloudLinkState {
    return this.state;
  }

  onModuleInit(): Promise<void> {
    return this.ready;
  }

  onModuleDestroy(): void {
    this.unsubscribe();
    this.listeners.clear();
  }

  onChange(listener: CloudLinkListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  replace(next: CloudLinkState): void {
    const previous = this.state;
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    if (previous.host && next.host && (previous.host.id !== next.host.id || previous.host.origin !== next.host.origin))
      this.set({});
    this.set(next);
  }

  private async firstAnswer(): Promise<void> {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      deadline = setTimeout(resolve, CloudLink.answerDeadlineMs);
      deadline.unref();
    });
    const answered = this.desktop.hostRequest(CloudLink.REQUEST).then(
      (link) => {
        if (link !== undefined) this.fromHost(link);
      },
      () => this.logger.warn('Could not ask the service host for the Cloud link.'),
    );
    await Promise.race([answered, waited]);
    clearTimeout(deadline);
  }

  private set(next: CloudLinkState): void {
    const previous = this.state;
    this.state = next;
    for (const listener of this.listeners) listener(next, previous);
  }

  private fromHost(value: unknown): void {
    const link = CloudLink.hostLinkSchema.safeParse(value);
    if (!link.success) {
      this.logger.warn('The service host sent an invalid Cloud link.');
      return;
    }
    if (!link.data) {
      this.replace(this.configured);
      return;
    }
    const { workspaceRoot, ...host } = link.data;
    this.replace({
      host,
      workspace: this.configured.workspace ?? {
        projects: [],
        gitOrigin: parseCloudOrigin(DEFAULT_WORKSPACE_GIT_ORIGIN),
      },
      workspaceRoot,
    });
  }
}
