import { TestBed } from '@angular/core/testing';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteCloud, RemoteFleetHost, RemoteTeamRole } from '@pi-kit/remote-protocol';
import { ComputerEnrollmentStore, type ComputerMode } from '@pi-kit/remote-workspace/data';
import { AddComputerWizard, type AddComputerPlace, type AddComputerRequest } from './add-computer-wizard';

describe('AddComputerWizard', () => {
  const team = '11111111-1111-4111-8111-111111111111';
  const host = '33333333-3333-4333-8333-333333333333';
  const other = '44444444-4444-4444-8444-444444444444';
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
  const account = (remotes: RemoteFleetHost[], role: RemoteTeamRole = 'owner'): RemoteCloud => ({
    subject: 'user-1',
    personal: false,
    canCreateTeam: true,
    teams: [{ id: team, name: 'Acme', role }],
    remotes,
  });
  const grant = () => ({ id: host, code: 'c'.repeat(43), expiresAt: Date.now() + 1_800_000 });
  const overview = { kind: 'overview', providers: [], skills: [], defaultModel: null };
  const requests: string[] = [];
  const enrollments: unknown[] = [];
  let enrollmentStatus = 201;
  let release = (): void => undefined;
  let held = false;

  const configure = () =>
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });

  /** A reload: the stores are gone, the tab's `sessionStorage` stays. */
  function reload(): void {
    TestBed.resetTestingModule();
    configure();
  }

  /** The first computer of the bug: Desktop, Continue, the code copied, then the page reloaded. */
  async function enrolledBeforeReload(mode: ComputerMode = 'desktop'): Promise<void> {
    await TestBed.inject(ComputerEnrollmentStore).start(team, 'Desktop computer', mode);
    reload();
  }

  async function mount(
    request: AddComputerRequest,
    remotes: RemoteFleetHost[] = [],
    initialStep?: string,
    cloud: RemoteCloud = account(remotes),
  ) {
    const fixture = TestBed.createComponent(AddComputerWizard);
    const places: AddComputerPlace[] = [];
    fixture.componentRef.setInput('account', cloud);
    fixture.componentRef.setInput('relayOrigin', 'https://cloud.example.com');
    fixture.componentRef.setInput('request', request);
    if (initialStep) fixture.componentRef.setInput('initialStep', initialStep);
    fixture.componentInstance.located.subscribe((place) => places.push(place));
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    const button = (name: string) =>
      [...element.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === name);
    const heading = () => element.querySelector('.pk-wizard-frame > h1')?.textContent?.trim();
    const connectState = () => element.querySelector('[data-testid="connect-state"]')?.getAttribute('data-connected');
    const next = () => element.querySelector<HTMLButtonElement>('.pk-wizard-frame > .foot .btn-primary');
    return { fixture, element, places, button, heading, connectState, next };
  }

  beforeEach(() => {
    requests.length = 0;
    enrollments.length = 0;
    enrollmentStatus = 201;
    held = false;
    sessionStorage.clear();
    vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
      const path = url.replace(/^.*\/api\/remote\/cloud/, '');
      requests.push((options.method ?? 'GET') + ' ' + path);
      if (path.endsWith('/workspace-enrollments')) {
        enrollments.push(JSON.parse(String(options.body)));
        return enrollmentStatus === 201
          ? Response.json(grant(), { status: 201 })
          : Response.json({ message: 'Refused.' }, { status: enrollmentStatus });
      }
      if (path.endsWith('/remotes') && options.method === 'POST')
        return Response.json({ id: host, connectorKey: 'k'.repeat(43) }, { status: 201 });
      if (held) await new Promise<void>((resolve) => (release = resolve));
      return Response.json(overview);
    });
    TestBed.resetTestingModule();
    configure();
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

  describe('after a reload of the Connect step', () => {
    const notice = (element: HTMLElement, tone: 'error' | 'info') =>
      element.querySelector(`pk-notice[data-tone="${tone}"]`);

    it('keeps waiting for the same computer, says the code is gone and asks for no second code', async () => {
      await enrolledBeforeReload();
      const { element, heading, places, connectState } = await mount({ team, host }, [], 'connect');
      expect(heading()).toBe('Connect Desktop computer');
      expect(element.querySelector('pk-computer-connect')).not.toBeNull();
      expect(connectState()).toBe('false');
      expect(notice(element, 'info')?.textContent).toContain('Already copied');
      expect(element.querySelector('input.mono')).toBeNull();
      expect(places.at(-1)).toEqual({ team, host, step: 'connect' });
      expect(enrollments).toHaveLength(1);
      expect(TestBed.inject(ComputerEnrollmentStore).pending()).toMatchObject({ host, name: 'Desktop computer' });
    });

    it('follows the computer that connects with the code it was given, by id and not by name', async () => {
      await enrolledBeforeReload();
      const { fixture, element, heading, connectState, next } = await mount({ team, host }, [], 'connect');
      expect(next()?.disabled).toBe(true);

      fixture.componentRef.setInput('account', account([remote({ name: 'Renamed on the computer' })]));
      await fixture.whenStable();
      expect(heading()).toBe('Connect Renamed on the computer');
      expect(connectState()).toBe('true');
      expect(notice(element, 'error')).toBeNull();
      expect(next()?.disabled).toBe(false);
      expect(enrollments).toHaveLength(1);
    });

    it('keeps the connected address when leaving setup so the wizard cannot navigate back over the session', async () => {
      await enrolledBeforeReload();
      const { fixture, places, element } = await mount({ team, host }, [], 'connect');
      fixture.componentRef.setInput('account', account([remote()]));
      await fixture.whenStable();
      const count = places.length;
      element.querySelector('dialog')!.dispatchEvent(new Event('cancel'));
      await fixture.whenStable();
      expect(TestBed.inject(ComputerEnrollmentStore).pending()).toBeNull();
      expect(places).toHaveLength(count);
      expect(places.at(-1)?.host).toBe(host);
    });

    it('ignores another computer of the team that connects meanwhile', async () => {
      await enrolledBeforeReload();
      const { fixture, connectState } = await mount({ team, host }, [], 'connect');
      fixture.componentRef.setInput('account', account([remote({ id: other, name: 'Desktop computer' })]));
      await fixture.whenStable();
      expect(connectState()).toBe('false');
    });

    it('gets a new code for the same computer id when the person goes back and continues', async () => {
      await enrolledBeforeReload();
      const { fixture, element, button, heading } = await mount({ team, host }, [], 'connect');
      button('Go back')?.click();
      await fixture.whenStable();
      expect(heading()).toBe('Where does pi-kit run?');
      expect(element.querySelector('pk-notice')).toBeNull();

      button('Continue')?.click();
      await vi.waitFor(() => expect(element.querySelector('input.mono')).not.toBeNull());
      expect(heading()).toBe('Connect Desktop computer');
      expect(notice(element, 'error')).toBeNull();
      expect(enrollments).toEqual([
        { name: 'Desktop computer', mode: 'desktop' },
        { name: 'Desktop computer', renew: host },
      ]);
    });

    it('asks for a new code for the same id from the Connect step too', async () => {
      await enrolledBeforeReload();
      const { button, element } = await mount({ team, host }, [], 'connect');
      button('Get a new code')!.click();
      await vi.waitFor(() => expect(element.querySelector('input.mono')).not.toBeNull());
      expect(enrollments.at(-1)).toEqual({ name: 'Desktop computer', renew: host });
    });

    it('shows the computer as offline when it connected and went away before the reload', async () => {
      await enrolledBeforeReload();
      const { element, button, heading } = await mount(
        { team, host },
        [remote({ name: 'Desktop computer', connected: false })],
        'connect',
      );
      expect(heading()).toBe('Connect Desktop computer');
      expect(element.querySelector('[data-testid="connect-offline"]')).not.toBeNull();
      expect(element.querySelector('pk-computer-connect')).toBeNull();
      expect(button('Close and finish later')).toBeDefined();
      expect(TestBed.inject(ComputerEnrollmentStore).pending()).toBeNull();
    });

    it('goes on with the setup when the computer connected before the reload', async () => {
      await enrolledBeforeReload();
      const { heading } = await mount({ team, host }, [remote({ name: 'Desktop computer' })], 'connect');
      await vi.waitFor(() => expect(heading()).toBe('How should pi reach a model?'));
      expect(TestBed.inject(ComputerEnrollmentStore).pending()).toBeNull();
    });

    it('keeps waiting for a manual connector under its id', async () => {
      await enrolledBeforeReload('connector');
      const { element, heading, button } = await mount({ team, host }, [], 'connect');
      expect(heading()).toBe('Connect Desktop computer');
      expect(element.querySelector('pk-computer-connect')).not.toBeNull();
      expect(element.textContent).not.toContain('k'.repeat(43));
      expect(button('Close and finish later')).toBeDefined();
    });

    it('takes nothing back for another computer id and starts at Where as before', async () => {
      await enrolledBeforeReload();
      const { heading, element, places } = await mount({ team, host: other }, [], 'connect');
      expect(heading()).toBe('Where does pi-kit run?');
      expect(notice(element, 'info')).not.toBeNull();
      expect(places.at(-1)).toEqual({ team, host: '', step: 'where' });
      expect(TestBed.inject(ComputerEnrollmentStore).pending()).toBeNull();
    });

    it('takes nothing back for a team the person does not own', async () => {
      await enrolledBeforeReload();
      const { heading } = await mount({ team, host }, [], 'connect', account([], 'viewer'));
      expect(heading()).toBe('Where does pi-kit run?');
      expect(TestBed.inject(ComputerEnrollmentStore).pending()).toBeNull();
    });

    it('takes nothing back when Add skills addresses the computer', async () => {
      await enrolledBeforeReload();
      const { heading } = await mount({ team, host, only: 'skills' }, [remote()]);
      expect(heading()).toBe('Add skills');
      expect(TestBed.inject(ComputerEnrollmentStore).pending()).toBeNull();
    });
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

  it('guides the desktop setup: copy the code here, open the app on the computer, continue once it is online', async () => {
    const { fixture, element, button, heading } = await mount({ team });
    button('Continue')?.click();
    await vi.waitFor(() => expect(heading()).toBe('Connect Desktop computer'));
    const text = element.textContent ?? '';
    const steps = element.querySelectorAll('.guide > li');
    expect(steps.length).toBe(4);
    expect(steps[0].contains(button('Copy setup code') ?? null)).toBe(true);
    expect(steps[1].querySelector('pk-desktop-download')).not.toBeNull();
    expect(text).toContain('https://cloud.example.com');
    expect(text).toContain('Desktop computer');
    expect(text).not.toContain('c'.repeat(43));
    expect(element.querySelector('[data-testid="install-command"]')).toBeNull();
    expect(element.querySelector<HTMLDetailsElement>('[data-testid="connect-qr"]')?.open).toBe(false);
    expect(element.querySelector('[data-testid="connect-state"][data-connected="false"]')).not.toBeNull();
    const foot = element.querySelector('.pk-wizard-frame > .foot')!;
    expect(foot.querySelector<HTMLButtonElement>('.btn-primary')?.disabled).toBe(true);
    expect(button('Go back')).toBeDefined();
    const close = vi.fn();
    fixture.componentInstance.closed.subscribe(close);
    button('Close and finish later')!.click();
    expect(close).toHaveBeenCalledOnce();
    expect(TestBed.inject(ComputerEnrollmentStore).pending()).not.toBeNull();
  });

  it('opens the QR code by default on a phone-sized screen', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width') }));
    const { element, button, heading } = await mount({ team });
    button('Continue')?.click();
    await vi.waitFor(() => expect(heading()).toBe('Connect Desktop computer'));
    expect(element.querySelector<HTMLDetailsElement>('[data-testid="connect-qr"]')?.open).toBe(true);
  });

  it('offers the CLI-only path: the install command first, then the code, with plain commands for an installed pi-kit', async () => {
    const { fixture, element, button, heading } = await mount({ team });
    const choices = [...element.querySelectorAll<HTMLButtonElement>('.pk-choices button')];
    choices.find((choice) => choice.textContent?.includes('CLI only'))?.click();
    await fixture.whenStable();
    expect(element.querySelector<HTMLInputElement>('input[name="name"]')?.value).toBe('Server');
    button('Continue')?.click();
    await vi.waitFor(() => expect(heading()).toBe('Connect Server'));
    const text = element.textContent ?? '';
    const origin = 'https://cloud.example.com';
    const steps = element.querySelectorAll('.guide > li');
    expect(steps.length).toBe(4);
    expect(steps[0].querySelector('[data-testid="install-command"]')?.textContent).toBe(
      `curl -fsSL ${origin}/install-workspace.sh | sh -s -- ${origin} headless`,
    );
    expect(steps[0].contains(button('Copy install command') ?? null)).toBe(true);
    expect(steps[1].contains(button('Copy setup code') ?? null)).toBe(true);
    expect(steps[0].textContent).toContain('pi-kit service install');
    expect(steps[0].textContent).toContain(`pi-kit remote cloud connect --url ${origin}`);
    expect(steps[0].textContent).toContain('pi-kit serve');
    expect(button('Copy connect command')).toBeDefined();
    expect(text).not.toContain('c'.repeat(43));
    expect(element.querySelector('pk-desktop-download')).toBeNull();
    expect(element.querySelector('[data-testid="connect-qr"]')).toBeNull();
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
