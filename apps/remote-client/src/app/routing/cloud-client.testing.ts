import { Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding, type Routes } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { RemoteAccessStore, type RemoteAccessStoreType, type RemoteConnection } from '@pi-kit/remote-access/data';
import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteCloud, RemoteFleetHost, RemoteTeamDetail } from '@pi-kit/remote-protocol';
import {
  CloudAccountStore,
  TeamInvitationStore,
  TeamStore,
  type CloudAccountStoreType,
  type TeamStoreType,
} from '@pi-kit/remote-teams/data';
import { CloudNotices } from '@pi-kit/remote-ui';
import { appRoutes } from '../app.routes';

@Component({ selector: 'pk-cloud-test-page', template: '' })
export class CloudTestPage {
  readonly page = input<string>();
  readonly team = input<string>();
  readonly computer = input<string>();
  readonly session = input<string>();
  readonly tab = input<string>();
  readonly step = input<string>();
  readonly only = input<string>();

  params(): Record<string, string> {
    const bound = {
      team: this.team(),
      computer: this.computer(),
      session: this.session(),
      tab: this.tab(),
      step: this.step(),
      only: this.only(),
    };
    return Object.fromEntries(
      Object.entries(bound).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
  }
}

export class CloudClient {
  static readonly cloud = 'https://cloud.test';
  static readonly team = '11111111-1111-4111-8111-111111111111';
  static readonly otherTeam = '22222222-2222-4222-8222-222222222222';
  static readonly computer = '33333333-3333-4333-8333-333333333333';
  static readonly thread = 'thread-1';
  static readonly invitation = 'i'.repeat(43);
  static readonly accessChanged = { key: 'cloud.workspace.shell.accessChanged' };

  readonly router: Router;
  readonly access: RemoteAccessStoreType;
  readonly accounts: CloudAccountStoreType;
  readonly teams: TeamStoreType;
  readonly invitations: InstanceType<typeof TeamInvitationStore>;
  readonly notices: CloudNotices;
  readonly requests: string[] = [];
  private session: unknown = CloudClient.browserSession(null);
  private account: unknown = 404;
  private readonly details = new Map<string, unknown>([[CloudClient.team, CloudClient.detail()]]);
  private harness: RouterTestingHarness | undefined;

  constructor(platform?: Partial<CloudPlatform>) {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => this.fetch(String(input), init));
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(CloudClient.routes(), withComponentInputBinding()),
        platform
          ? { provide: CloudPlatform, useValue: platform }
          : { provide: CloudPlatform, useClass: WebCloudPlatform },
      ],
    });
    this.router = TestBed.inject(Router);
    this.access = TestBed.inject(RemoteAccessStore);
    this.accounts = TestBed.inject(CloudAccountStore);
    this.teams = TestBed.inject(TeamStore);
    this.invitations = TestBed.inject(TeamInvitationStore);
    this.notices = TestBed.inject(CloudNotices);
  }

  static routes(): Routes {
    return appRoutes.map((route) => (route.loadComponent ? { ...route, loadComponent: () => CloudTestPage } : route));
  }

  static cloudAccount(patch: Partial<RemoteCloud> = {}): RemoteCloud {
    return {
      teams: [{ id: CloudClient.team, name: 'Studio', role: 'owner' }],
      remotes: [CloudClient.host()],
      subject: 'alice',
      personal: false,
      canCreateTeam: true,
      ...patch,
    };
  }

  static personalAccount(): RemoteCloud {
    return CloudClient.cloudAccount({ teams: [], remotes: [], personal: true });
  }

  static host(patch: Partial<RemoteFleetHost> = {}): RemoteFleetHost {
    return {
      id: CloudClient.computer,
      name: 'Mac Studio',
      connected: true,
      teamId: CloudClient.team,
      running: 0,
      waiting: [],
      ...patch,
    };
  }

  static detail(patch: Partial<RemoteTeamDetail> = {}): RemoteTeamDetail {
    return {
      id: CloudClient.team,
      name: 'Studio',
      role: 'owner',
      members: [{ subject: 'alice', role: 'owner' }],
      remotes: [{ id: CloudClient.computer, name: 'Mac Studio', connected: true }],
      requiredSkills: [],
      skillInstalls: [],
      providers: [],
      hostPolicy: { roomsDisabled: false, attendantDisabled: false },
      ...patch,
    };
  }

  static browserSession(expiresAt: number | null): unknown {
    return { signInEnabled: true, signInOrigin: CloudClient.cloud, expiresAt };
  }

  static paired(): RemoteConnection {
    return {
      mode: 'paired',
      origin: CloudClient.cloud,
      session: { token: 'p'.repeat(43), expiresAt: Date.now() + 3_600_000 },
    };
  }

  static phone(): Partial<CloudPlatform> {
    return {
      native: true,
      name: 'ios',
      loadSession: () =>
        Promise.resolve(
          JSON.stringify({
            mode: 'mobile',
            origin: CloudClient.cloud,
            session: { token: 'mobile_' + 't'.repeat(43), expiresAt: Date.now() + 3_600_000 },
          }),
        ),
      saveSession: () => Promise.resolve(),
      clearSession: () => Promise.resolve(),
    };
  }

  static async settle(): Promise<void> {
    for (let turn = 0; turn < 4; turn++) {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    }
    TestBed.tick();
  }

  signIn(account: unknown = CloudClient.cloudAccount()): void {
    this.session = CloudClient.browserSession(Date.now() + 3_600_000);
    this.account = account;
  }

  serve(account: unknown): void {
    this.account = account;
  }

  serveTeam(id: string, detail: unknown): void {
    this.details.set(id, detail);
  }

  sent(request: string): number {
    return this.requests.filter((sent) => sent === request).length;
  }

  async open(url: string): Promise<string> {
    await this.router.navigateByUrl(url);
    await CloudClient.settle();
    return this.router.url;
  }

  async page(url: string): Promise<CloudTestPage> {
    this.harness ??= await RouterTestingHarness.create();
    const page = await this.harness.navigateByUrl(url, CloudTestPage);
    await CloudClient.settle();
    return page;
  }

  dispose(): void {
    TestBed.resetTestingModule();
    CloudHttp.setMobileSession();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }

  private static stream(signal?: AbortSignal | null): Response {
    return new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) =>
          signal?.addEventListener('abort', () => controller.error(new Error('Stream closed.')), { once: true }),
      }),
    );
  }

  private async fetch(input: string, init: RequestInit = {}): Promise<Response> {
    const { pathname } = new URL(input, window.location.origin);
    const method = init.method ?? 'GET';
    this.requests.push(`${method} ${pathname}`);
    if (pathname.startsWith('/api/remote/hosts/')) return CloudClient.stream(init.signal);
    if (method !== 'GET') return new Response(null, { status: 204 });
    const team = /^\/api\/remote\/cloud\/teams\/([^/]+)$/.exec(pathname)?.[1];
    const outcome =
      pathname === '/api/remote/auth/session'
        ? this.session
        : pathname === '/api/remote/cloud'
          ? this.account
          : ((team && this.details.get(team)) ?? 404);
    if (outcome instanceof Error) throw outcome;
    return typeof outcome === 'number' ? new Response(null, { status: outcome }) : Response.json(outcome);
  }
}
