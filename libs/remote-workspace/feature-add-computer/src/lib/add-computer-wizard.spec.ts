import { TestBed } from '@angular/core/testing';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteCloud, RemoteFleetHost } from '@pi-kit/remote-protocol';
import { ComputerEnrollmentStore } from '@pi-kit/remote-workspace/data';
import { AddComputerWizard, type AddComputerPlace, type AddComputerRequest } from './add-computer-wizard';

describe('AddComputerWizard', () => {
  const team = '11111111-1111-4111-8111-111111111111';
  const host = '33333333-3333-4333-8333-333333333333';
  const remote = (patch: Partial<RemoteFleetHost> = {}): RemoteFleetHost => ({
    id: host,
    teamId: team,
    name: 'Build server',
    connected: true,
    canControl: true,
    running: 0,
    waiting: [],
    workspace: { projects: [], canConfigure: true },
    ...patch,
  });
  const account = (remotes: RemoteFleetHost[]): RemoteCloud => ({
    subject: 'user-1',
    personal: false,
    canCreateTeam: true,
    teams: [{ id: team, name: 'Acme', role: 'owner' }],
    remotes,
  });
  const grant = () => ({ id: host, code: 'c'.repeat(43), expiresAt: Date.now() + 1_800_000 });
  const overview = { kind: 'overview', providers: [], skills: [], defaultModel: null };
  const requests: string[] = [];
  let enrollmentStatus = 201;
  let release = (): void => undefined;
  let held = false;

  async function mount(request: AddComputerRequest, remotes: RemoteFleetHost[] = [], initialStep?: string) {
    const fixture = TestBed.createComponent(AddComputerWizard);
    const places: AddComputerPlace[] = [];
    fixture.componentRef.setInput('account', account(remotes));
    fixture.componentRef.setInput('relayOrigin', 'https://cloud.example.com');
    fixture.componentRef.setInput('request', request);
    if (initialStep) fixture.componentRef.setInput('initialStep', initialStep);
    fixture.componentInstance.located.subscribe((place) => places.push(place));
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    const button = (name: string) =>
      [...element.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === name);
    const heading = () => element.querySelector('.pk-wizard-frame > h1')?.textContent?.trim();
    return { fixture, element, places, button, heading };
  }

  beforeEach(() => {
    requests.length = 0;
    enrollmentStatus = 201;
    held = false;
    vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
      const path = url.replace(/^.*\/api\/remote\/cloud/, '');
      requests.push((options.method ?? 'GET') + ' ' + path);
      if (path.endsWith('/workspace-enrollments'))
        return enrollmentStatus === 201
          ? Response.json(grant(), { status: 201 })
          : Response.json({ message: 'Refused.' }, { status: enrollmentStatus });
      if (held) await new Promise<void>((resolve) => (release = resolve));
      return Response.json(overview);
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement): void {
        this.setAttribute('open', '');
      },
      close(this: HTMLDialogElement): void {
        this.removeAttribute('open');
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks for a host update for custom endpoints on an older computer', async () => {
    const { element } = await mount({ team, host }, [remote()], 'models');
    const choice = () => element.querySelector<HTMLButtonElement>('[data-testid="choose-endpoint"]');
    await vi.waitFor(() => expect(choice()?.disabled).toBe(true));
    expect(choice()?.textContent).toContain('Update pi-kit on this computer');
  });

  it('saves a named provider on the selected computer and shows its display name', async () => {
    const provider = 'custom-openai-' + 'a'.repeat(32);
    const endpoint = { name: 'Acme', baseUrl: 'https://acme.test/v1', models: ['team/only-model'] };
    const saved: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      if (body.action === 'endpointSave') {
        saved.push([url, body.endpoint]);
        return Response.json({ kind: 'endpoint', endpoint: { ...endpoint, provider, hasApiKey: true } });
      }
      if (body.action === 'models')
        return Response.json({
          kind: 'models',
          models: saved.length ? [{ provider, modelId: endpoint.models[0], name: 'Only model' }] : [],
        });
      return Response.json({
        ...overview,
        canSetUpEndpoints: true,
        providers: saved.length
          ? [{ id: provider, name: endpoint.name, methods: [], configured: true, stored: false }]
          : [],
      });
    });
    const { element, fixture } = await mount({ team, host }, [remote()], 'models');
    const test = (id: string) => element.querySelector<HTMLInputElement>('[data-testid="' + id + '"]');
    await vi.waitFor(() => expect(test('choose-endpoint')?.disabled).toBe(false));
    test('choose-endpoint')!.click();
    await fixture.whenStable();
    for (const [id, value] of Object.entries({
      name: endpoint.name,
      url: endpoint.baseUrl,
      models: endpoint.models[0],
      key: 'secret-fixture',
    })) {
      const field = test('endpoint-' + id)!;
      field.value = value;
      field.dispatchEvent(new Event('input'));
    }
    await fixture.whenStable();
    test('endpoint-save')!.click();
    await vi.waitFor(() => expect(test('edit-endpoint')).toBeTruthy());
    expect(saved).toEqual([
      [
        expect.stringContaining('/hosts/' + host + '/workspace/configuration'),
        { ...endpoint, apiKey: 'secret-fixture' },
      ],
    ]);
    expect(element.textContent).toContain(endpoint.name);
    expect(element.textContent).not.toContain('secret-fixture');
    expect(element.textContent).not.toContain(provider);
  });

  it('opens Add skills as a standalone dialog for the chosen computer', async () => {
    const { element, heading, button, fixture } = await mount({ team, host, only: 'skills' }, [remote()]);
    expect(heading()).toBe('Add skills');
    expect(element.querySelector('dialog.skills-dialog[open] pk-computer-skills')).not.toBeNull();
    const close = vi.fn();
    fixture.componentInstance.closed.subscribe(close);
    button('Done')!.click();
    expect(close).toHaveBeenCalledOnce();
  });

  it('returns to Where with a notice when the address names a computer it has no setup code for', async () => {
    const { element, places, heading } = await mount({ team, host }, [], 'connect');
    expect(heading()).toBe('Where does pi-kit run?');
    expect(element.textContent).toContain('The setup code for that computer is no longer on this page.');
    expect(places.at(-1)).toEqual({ team, host: '', step: 'where' });
  });

  it('shows an offline computer of the team as offline, with a way out, instead of an empty Connect step', async () => {
    const { element, button, heading } = await mount({ team, host }, [remote({ connected: false })], 'models');
    expect(heading()).toBe('Connect Build server');
    expect(element.textContent).toContain('Build server is offline.');
    expect(button('Close and finish later')).toBeDefined();
    expect(button('Go back')).toBeUndefined();
    expect(element.querySelector('pk-computer-connect')).toBeNull();
  });

  it('opens the first missing step of a connected computer whatever step the address asks for', async () => {
    const { heading } = await mount({ team, host }, [remote()], 'connect');
    await vi.waitFor(() => expect(heading()).toBe('How should pi reach a model?'));
  });

  it('keeps the waiting enrollment when the address carries its computer id', async () => {
    await TestBed.inject(ComputerEnrollmentStore).start(team, 'Build server', 'docker');
    const { element, heading } = await mount({ team, host }, [], 'connect');
    expect(heading()).toBe('Connect Build server');
    expect(element.querySelector('pk-computer-connect')).not.toBeNull();
  });

  it('shows a failed enrollment once and not again when the wizard opens the next time', async () => {
    enrollmentStatus = 503;
    const first = await mount({ team });
    first.button('Continue')?.click();
    await vi.waitFor(() => expect(first.element.textContent).toContain('Too many recent setup codes.'));
    expect(first.heading()).toBe('Where does pi-kit run?');
    first.fixture.destroy();

    const second = await mount({ team });
    expect(second.heading()).toBe('Where does pi-kit run?');
    expect(second.element.textContent).not.toContain('Too many recent setup codes.');
  });

  it('enrolls once when going back from Connect and continuing with the same choice', async () => {
    const { fixture, button, heading } = await mount({ team });
    button('Continue')?.click();
    await vi.waitFor(() => expect(heading()).toBe('Connect Desktop computer'));
    button('Go back')?.click();
    await fixture.whenStable();
    expect(heading()).toBe('Where does pi-kit run?');
    button('Continue')?.click();
    await vi.waitFor(() => expect(heading()).toBe('Connect Desktop computer'));
    expect(requests.filter((request) => request.endsWith('/workspace-enrollments'))).toHaveLength(1);
  });

  it('waits for the model check after connecting, once, and does not pull the person back from a later step', async () => {
    const { fixture, element, button, heading } = await mount({ team });
    button('Continue')?.click();
    await vi.waitFor(() => expect(heading()).toBe('Connect Desktop computer'));
    held = true;
    fixture.componentRef.setInput('account', account([remote({ name: 'Desktop computer' })]));
    await fixture.whenStable();
    const next = () => element.querySelector<HTMLButtonElement>('.pk-wizard-frame > .foot .btn-primary');
    expect(next()?.disabled).toBe(false);

    next()?.click();
    await fixture.whenStable();
    expect(next()?.disabled).toBe(true);
    next()?.click();
    expect(requests.filter((request) => request.endsWith('/workspace/configuration'))).toHaveLength(1);

    element.querySelector<HTMLButtonElement>('[data-step-id="project"] button')?.click();
    await fixture.whenStable();
    expect(heading()).toBe('Where may pi work?');
    held = false;
    release();
    await fixture.whenStable();
    await vi.waitFor(() => expect(heading()).toBe('Where may pi work?'));
  });
});
