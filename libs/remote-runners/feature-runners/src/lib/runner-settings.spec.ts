import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { CloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteTeamDetail } from '@pi-kit/remote-protocol';
import { CloudNotices } from '@pi-kit/remote-ui';
import { RunnerSettings } from './runner-settings';

@Component({
  imports: [RunnerSettings],
  template: `<pk-runner-settings [team]="team()" />`,
})
class Host {
  readonly team = signal(RunnerFixture.detail());
}

class RunnerFixture {
  static readonly team = '11111111-1111-4111-8111-111111111111';
  static readonly group = '22222222-2222-4222-8222-222222222222';
  static readonly pool = '33333333-3333-4333-8333-333333333333';
  static readonly job = '44444444-4444-4444-8444-444444444444';
  static readonly machine = '55555555-5555-4555-8555-555555555555';
  static readonly origin = 'https://cloud.test';
  static readonly token = 'mobile_' + 't'.repeat(43);
  static readonly repository = 'https://git.example.com/acme/app';

  static detail(): RemoteTeamDetail {
    return {
      id: RunnerFixture.team,
      name: 'Studio',
      role: 'owner',
      members: [{ subject: 'alice', role: 'owner' }],
      remotes: [],
      requiredSkills: [],
      skillInstalls: [],
      providers: [],
      hostPolicy: { roomsDisabled: false, attendantDisabled: false },
    };
  }

  static dashboard(mode: 'machine' | 'kubernetes') {
    return {
      groups: [
        {
          id: mode === 'machine' ? RunnerFixture.group : RunnerFixture.pool,
          name: 'Lab',
          mode,
          repositories: [RunnerFixture.repository],
          concurrency: 1,
        },
      ],
      runners: [],
      jobs: [
        {
          id: RunnerFixture.job,
          groupId: mode === 'machine' ? RunnerFixture.group : RunnerFixture.pool,
          repository: RunnerFixture.repository,
          commit: 'a'.repeat(40),
          branch: 'main',
          labels: [],
          title: 'Fix the build',
          state: 'succeeded',
          attempt: 3,
          createdAt: '2026-12-01T10:00:00.000Z',
          pullRequest: null,
        },
      ],
    };
  }

  static jobDetail() {
    return {
      ...RunnerFixture.dashboard('machine').jobs[0],
      instruction: 'Make the build pass.',
      result: null,
      attempts: [
        { attempt: 1, runner: 'Lab machine', state: 'lost' },
        { attempt: 2, runner: 'Lab machine', state: 'paused' },
        { attempt: 3, runner: 'Lab machine', state: 'succeeded' },
      ],
    };
  }
}

describe('RunnerSettings', () => {
  const { team, origin, token, job } = RunnerFixture;
  const base = `/api/remote/cloud/teams/${team}/runners`;
  const requests: { request: string; body: unknown }[] = [];
  let mode: 'machine' | 'kubernetes';
  let refuse: boolean;
  let machines: unknown[];
  let fixture: ComponentFixture<Host>;
  let element: HTMLElement;

  const sent = (request: string): unknown[] =>
    requests.filter((made) => made.request === request).map(({ body }) => body);
  const button = (name: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll<HTMLButtonElement>('button')].find(
      (candidate) => candidate.textContent?.trim() === name || candidate.getAttribute('aria-label') === name,
    );
  const fill = (name: string, value: string): void => {
    const field = element.querySelector<HTMLInputElement | HTMLTextAreaElement>(`dialog [name="${name}"]`);
    if (field) field.value = value;
  };
  const mount = async (): Promise<void> => {
    fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    element = fixture.nativeElement;
    await vi.waitFor(() => expect(button('New job')).toBeDefined());
  };

  beforeEach(() => {
    requests.length = 0;
    mode = 'machine';
    refuse = false;
    machines = [];
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init: RequestInit = {}) => {
      const { pathname } = new URL(String(input));
      const method = init.method ?? 'GET';
      requests.push({
        request: `${method} ${pathname}`,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (pathname === base)
        return Promise.resolve(Response.json({ ...RunnerFixture.dashboard(mode), runners: machines }));
      if (method === 'POST' && pathname === `${base}/machines/${RunnerFixture.machine}/revoke`)
        return Promise.resolve(new Response(null, { status: refuse ? 503 : 204 }));
      if (pathname === `${base}/jobs/${job}`) return Promise.resolve(Response.json(RunnerFixture.jobDetail()));
      if (method === 'POST' && pathname === `${base}/jobs`)
        return Promise.resolve(refuse ? new Response(null, { status: 503 }) : Response.json({ id: job }));
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    TestBed.configureTestingModule({
      providers: [{ provide: CloudPlatform, useValue: { native: true, name: 'ios' } }],
    });
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement): void {
        this.setAttribute('open', '');
      },
      close(this: HTMLDialogElement): void {
        this.removeAttribute('open');
      },
    });
    TestBed.inject(RemoteAccessStore).activate({
      mode: 'mobile',
      origin,
      session: { token, expiresAt: Date.now() + 3_600_000 },
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    CloudHttp.setMobileSession();
    vi.unstubAllGlobals();
  });

  it('keeps what it shows when the team is read again', async () => {
    await mount();
    expect(sent(`GET ${base}`)).toHaveLength(1);

    fixture.componentInstance.team.set(RunnerFixture.detail());
    await fixture.whenStable();

    expect(sent(`GET ${base}`)).toHaveLength(1);
    expect(button('New job')).toBeDefined();
  });

  it('says in words how each attempt of a job ended', async () => {
    await mount();

    button('Fix the build')?.click();
    await vi.waitFor(() => expect(element.querySelectorAll('.runner-attempt')).toHaveLength(3));

    const attempts = [...element.querySelectorAll('.runner-attempt p')].map((line) =>
      line.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(attempts).toEqual([
      'Attempt 1 · Lab machine · lost',
      'Attempt 2 · Lab machine · unknown',
      'Attempt 3 · Lab machine · succeeded',
    ]);
  });

  it('tells the owner to connect a runner pool to the Cloud that is signed in', async () => {
    mode = 'kubernetes';
    await mount();

    button('New runner')?.click();
    await fixture.whenStable();

    const facts = [...element.querySelectorAll('dialog code')].map((code) => code.textContent?.trim());
    expect(facts).toEqual([origin, RunnerFixture.pool]);
    expect(element.querySelector('dialog')?.textContent).not.toContain(window.location.origin);
  });

  it('queues a job that is sent again under one request, and tells why it was not queued', async () => {
    await mount();
    refuse = true;
    button('New job')?.click();
    await fixture.whenStable();
    fill('commit', 'b'.repeat(40));
    fill('title', 'Ship it');
    fill('instruction', 'Release the build.');
    const form = element.querySelector('dialog form');

    form?.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(sent(`POST ${base}/jobs`)).toHaveLength(1));
    await vi.waitFor(() => expect(element.querySelector('dialog [role="alert"], dialog pk-notice')).not.toBeNull());

    refuse = false;
    form?.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(sent(`POST ${base}/jobs`)).toHaveLength(2));
    await vi.waitFor(() => expect(element.querySelector('dialog')).toBeNull());

    const [first, second] = sent(`POST ${base}/jobs`);
    expect(first).toMatchObject({ title: 'Ship it', groupId: RunnerFixture.group, branch: 'main' });
    expect(second).toEqual(first);
  });

  it('revokes a runner from its row only after the confirmation, and says so once', async () => {
    machines = [
      {
        id: RunnerFixture.machine,
        groupId: RunnerFixture.group,
        name: 'Lab machine',
        platform: 'linux',
        arch: 'x64',
        labels: [],
        version: '0.97.1',
        status: 'online',
        lastSeen: null,
      },
    ];
    await mount();
    const revoke = `POST ${base}/machines/${RunnerFixture.machine}/revoke`;
    const trigger = await vi.waitFor(() => {
      const found = button('Revoke Lab machine');
      expect(found).toBeDefined();
      return found;
    });
    expect(trigger?.classList.contains('pk-remove-trigger')).toBe(true);
    expect(trigger?.classList.contains('btn-error')).toBe(false);

    trigger?.click();
    await fixture.whenStable();
    const dialog = element.querySelector('dialog');
    expect(dialog?.querySelector('h2')?.textContent?.trim()).toBe('Revoke runner');
    expect(dialog?.textContent).toContain('Lab machine loses access at once');
    expect(sent(revoke)).toHaveLength(0);

    refuse = true;
    button('Revoke runner')?.click();
    await vi.waitFor(() => expect(sent(revoke)).toHaveLength(1));
    await vi.waitFor(() => expect(element.querySelector('dialog [role="alert"]')).not.toBeNull());
    expect(TestBed.inject(CloudNotices).message()).toBeNull();

    refuse = false;
    button('Revoke runner')?.click();
    await vi.waitFor(() => expect(sent(revoke)).toHaveLength(2));
    await vi.waitFor(() => expect(element.querySelector('dialog')).toBeNull());
    expect(TestBed.inject(CloudNotices).message()).toEqual({ key: 'cloud.runners.machine.revoked' });
    expect(element.querySelector('p[role="status"]')).toBeNull();
  });

  it('asks for what is missing before it sends a job', async () => {
    await mount();
    button('New job')?.click();
    await fixture.whenStable();
    fill('commit', 'not-a-commit');

    element.querySelector('dialog form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();

    expect(sent(`POST ${base}/jobs`)).toHaveLength(0);
    expect(element.querySelector('dialog')?.textContent).toContain('Choose a repository and enter a branch');
  });
});
