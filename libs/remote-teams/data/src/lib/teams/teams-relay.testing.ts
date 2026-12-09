import { TestBed } from '@angular/core/testing';
import { RemoteAccessStore, type RemoteAccessStoreType, type RemoteConnection } from '@pi-kit/remote-access/api';
import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteCloud, RemoteFleetHost, RemoteTeamDetail } from '@pi-kit/remote-protocol';

export type RelayRequest = { method: string; path: string; body: unknown; authorization: string | null };

export class TeamsRelay {
  static readonly origin = 'https://cloud.test';
  static readonly team = '11111111-1111-4111-8111-111111111111';
  static readonly otherTeam = '22222222-2222-4222-8222-222222222222';
  static readonly computer = '33333333-3333-4333-8333-333333333333';
  static readonly otherComputer = '44444444-4444-4444-8444-444444444444';
  static readonly mobileToken = 'mobile_' + 't'.repeat(43);
  static readonly phone: Partial<CloudPlatform> = {
    native: true,
    name: 'ios',
    clearSession: () => Promise.resolve(),
  };

  readonly access: RemoteAccessStoreType;
  readonly requests: RelayRequest[] = [];
  private readonly outcomes = new Map<string, unknown>();
  private readonly held = new Map<string, Promise<void>>();

  constructor(platform?: Partial<CloudPlatform>) {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => this.fetch(String(input), init));
    sessionStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        platform
          ? { provide: CloudPlatform, useValue: platform }
          : { provide: CloudPlatform, useClass: WebCloudPlatform },
      ],
    });
    this.access = TestBed.inject(RemoteAccessStore);
    this.account(TeamsRelay.cloud());
  }

  static cloud(patch: Partial<RemoteCloud> = {}): RemoteCloud {
    return {
      teams: [{ id: TeamsRelay.team, name: 'Studio', role: 'owner' }],
      remotes: [TeamsRelay.host(TeamsRelay.computer)],
      subject: 'alice',
      personal: false,
      canCreateTeam: true,
      ...patch,
    };
  }

  static host(id: string, patch: Partial<RemoteFleetHost> = {}): RemoteFleetHost {
    return { id, name: 'Mac Studio', connected: true, teamId: TeamsRelay.team, running: 0, waiting: [], ...patch };
  }

  static detail(patch: Partial<RemoteTeamDetail> = {}): RemoteTeamDetail {
    return {
      id: TeamsRelay.team,
      name: 'Studio',
      role: 'owner',
      members: [
        { subject: 'alice', role: 'owner' },
        { subject: 'bob', role: 'operator' },
      ],
      remotes: [{ id: TeamsRelay.computer, name: 'Mac Studio', connected: true }],
      requiredSkills: [],
      skillInstalls: [],
      providers: [],
      hostPolicy: { roomsDisabled: false, attendantDisabled: false },
      ...patch,
    };
  }

  static browser(): RemoteConnection {
    return { mode: 'browser', origin: TeamsRelay.origin, session: { expiresAt: Date.now() + 3_600_000 } };
  }

  static paired(): RemoteConnection {
    return {
      mode: 'paired',
      origin: TeamsRelay.origin,
      session: { token: 'p'.repeat(43), expiresAt: Date.now() + 3_600_000 },
    };
  }

  static mobile(): RemoteConnection {
    return {
      mode: 'mobile',
      origin: TeamsRelay.origin,
      session: { token: TeamsRelay.mobileToken, expiresAt: Date.now() + 3_600_000 },
    };
  }

  static teamRoute(id: string = TeamsRelay.team): string {
    return `GET /teams/${id}`;
  }

  static async settle(): Promise<void> {
    for (let turn = 0; turn < 3; turn++) {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
    }
    TestBed.tick();
  }

  static async advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    await TeamsRelay.settle();
  }

  account(outcome: unknown): void {
    this.answer('GET /', outcome);
  }

  team(outcome: unknown, id: string = TeamsRelay.team): void {
    this.answer(TeamsRelay.teamRoute(id), outcome);
  }

  answer(route: string, outcome: unknown): void {
    this.outcomes.set(route, outcome);
  }

  hold(route: string): () => void {
    let release: () => void = () => undefined;
    this.held.set(
      route,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    return () => {
      this.held.delete(route);
      release();
    };
  }

  sent(route: string): RelayRequest[] {
    return this.requests.filter(({ method, path }) => `${method} ${path}` === route);
  }

  async signIn(connection: RemoteConnection = TeamsRelay.browser()): Promise<RemoteConnection> {
    this.access.activate(connection);
    await TeamsRelay.settle();
    return connection;
  }

  dispose(): void {
    TestBed.resetTestingModule();
    CloudHttp.setMobileSession();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }

  private async fetch(input: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(input, TeamsRelay.origin);
    const method = init.method ?? 'GET';
    const path = url.pathname.slice('/api/remote/cloud'.length) || '/';
    const route = `${method} ${path}`;
    this.requests.push({
      method,
      path,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      authorization: new Headers(init.headers).get('Authorization'),
    });
    await this.held.get(route);
    const outcome = this.outcomes.has(route) ? this.outcomes.get(route) : method === 'GET' ? 404 : 204;
    if (outcome instanceof Error) throw outcome;
    if (typeof outcome === 'number') return new Response(null, { status: outcome });
    return Response.json(outcome);
  }
}
