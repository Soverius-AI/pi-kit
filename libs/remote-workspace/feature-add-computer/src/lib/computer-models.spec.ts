import { TestBed } from '@angular/core/testing';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import { ComputerModels } from './computer-models';

describe('ComputerModels', () => {
  const host = '33333333-3333-4333-8333-333333333333';
  const endpoint = 'custom-openai-' + 'a'.repeat(32);
  const empty = { kind: 'overview', providers: [], skills: [], defaultModel: null };
  const connected = (id: string, name: string, patch: Record<string, unknown> = {}) => ({
    id,
    name,
    methods: ['api_key'],
    configured: true,
    stored: true,
    ...patch,
  });
  let overview: Record<string, unknown> = empty;

  async function mount(inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(ComputerModels);
    fixture.componentRef.setInput('host', host);
    fixture.componentRef.setInput('hostName', 'Build server');
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    const test = <T extends HTMLElement = HTMLElement>(id: string) =>
      element.querySelector<T>('[data-testid="' + id + '"]');
    const button = (name: string) =>
      [...element.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === name);
    const advanced = () => test<HTMLDetailsElement>('advanced-options');
    const dialog = () => element.querySelector('pk-cloud-dialog');
    await vi.waitFor(() => expect(test('choose-account')).not.toBeNull());
    return { fixture, element, test, button, advanced, dialog };
  }

  beforeEach(() => {
    overview = empty;
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit = {}) => {
      const body = options.body ? JSON.parse(String(options.body)) : {};
      if (body.action === 'models') return Response.json({ kind: 'models', models: [] });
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

  it('leads with three plain ways and keeps the technical ones behind Advanced options while nothing is connected', async () => {
    const { element, test, advanced } = await mount({ canSetUpLocalModels: true });
    expect(test('model-summary')).toBeNull();
    expect(test('default-model')).toBeNull();
    expect(element.textContent).not.toContain('Default model');
    expect(element.querySelector('h2')).toBeNull();

    const primary = element.querySelector('[role="group"][aria-label="AI options"]')!;
    const titles = [...primary.querySelectorAll('button .t')]
      .filter((item) => !item.closest('details'))
      .map((item) => item.textContent?.trim());
    expect(titles).toEqual(['Sign in with an account', 'Use an API key', 'Run on the connected computer']);
    expect(test('choose-account')?.textContent).toContain('ChatGPT, GitHub Copilot and more');

    expect(advanced()?.open).toBe(false);
    expect(advanced()?.querySelector('summary')?.textContent?.trim()).toBe('Advanced options');
    expect(advanced()?.querySelector('[data-testid="choose-endpoint"]')).not.toBeNull();
    expect(advanced()?.querySelector('[data-testid="choose-acp"]')).not.toBeNull();
    expect(element.querySelectorAll('[data-testid="choose-endpoint"]')).toHaveLength(1);
    expect(element.querySelectorAll('[data-testid="choose-acp"]')).toHaveLength(1);
  });

  it('places sign-in above the API key, local model and advanced options', async () => {
    const { element, test, advanced } = await mount({ canSetUpLocalModels: true });
    expect(test('choose-account')?.classList.contains('pk-wizard-choice')).toBe(true);
    const ways = element.querySelector('[role="group"][aria-label="AI options"] .pk-wizard-ways')!;
    const rows = [...ways.children].filter((child) => child.tagName === 'BUTTON');
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual(['choose-key', 'choose-local']);
    expect(rows.every((row) => row.classList.contains('pk-wizard-way'))).toBe(true);
    expect(advanced()?.parentElement).toBe(ways);
    expect(ways.lastElementChild).toBe(advanced());
    expect([...advanced()!.querySelectorAll('button')].every((row) => row.classList.contains('pk-wizard-way'))).toBe(
      true,
    );
  });

  it('shows what is connected and the default model once a provider is available', async () => {
    overview = { ...empty, providers: [connected('openai', 'OpenAI')] };
    const { test, element } = await mount();
    expect(test('model-summary')).not.toBeNull();
    expect(test('default-model')?.textContent).toContain('Not chosen yet');
    expect(element.textContent).toContain('OpenAI');
    expect(element.querySelector('h2')?.textContent?.trim()).toBe('Add another provider');
  });

  it('highlights the default model action until a model is chosen', async () => {
    overview = { ...empty, providers: [connected('openai', 'OpenAI')] };
    const before = await mount();
    const tile = (root: HTMLElement) => root.querySelector('[data-testid="model-summary"] .pk-wizard-summary > .tile');
    expect(tile(before.element)?.classList.contains('ok')).toBe(false);
    expect(before.button('Choose default model')?.classList.contains('btn-primary')).toBe(true);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
    overview = {
      ...empty,
      providers: [connected('openai', 'OpenAI')],
      defaultModel: { provider: 'openai', modelId: 'gpt-5' },
    };
    const after = await mount();
    expect(tile(after.element)?.classList.contains('ok')).toBe(true);
    expect(after.test('default-model')?.textContent).toContain('gpt-5 · OpenAI');
    expect(after.button('Choose default model')?.classList.contains('btn-primary')).toBe(false);
  });

  it('treats team provider keys as a source worth choosing a default model for', async () => {
    const { test } = await mount({ teamProviders: ['anthropic'] });
    expect(test('model-summary')).not.toBeNull();
    expect(test('model-summary')?.textContent).toContain('Team provider keys');
    expect(test('default-model')).not.toBeNull();
  });

  it('follows the local model policy and the computer version', async () => {
    const off = await mount({ localModelsOff: true, canSetUpLocalModels: true });
    expect(off.test('choose-local')).toBeNull();
    expect(off.test('local-models-off')?.textContent).toContain('turned local models off');

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
    const old = await mount({ canSetUpLocalModels: false });
    expect(old.test<HTMLButtonElement>('choose-local')?.disabled).toBe(true);
    expect(old.test('choose-local')?.textContent).toContain('Update pi-kit on this computer');
    expect(old.test<HTMLButtonElement>('choose-endpoint')?.disabled).toBe(true);
    expect(old.test('choose-endpoint')?.textContent).toContain('Update pi-kit on this computer');
  });

  it('returns to the choices with nothing selected when a way is backed out of', async () => {
    const { fixture, test, dialog } = await mount();
    test('choose-account')!.click();
    await fixture.whenStable();
    expect(dialog()).not.toBeNull();
    expect(test('choose-account')?.getAttribute('aria-pressed')).toBe('true');
    test('way-back')!.click();
    await fixture.whenStable();
    expect(dialog()).toBeNull();
    expect(test('choose-account')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('returns to the choices with the notice when the only provider is signed out from the confirmation', async () => {
    const chatgpt = (signedIn: boolean) =>
      connected('openai-codex', 'ChatGPT', { methods: ['oauth'], configured: signedIn, stored: signedIn });
    let signedIn = false;
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit = {}) => {
      const body = options.body ? JSON.parse(String(options.body)) : {};
      switch (body.action) {
        case 'models':
          return Response.json({ kind: 'models', models: [] });
        case 'signIn':
          return Response.json({ kind: 'login', id: '55555555-5555-4555-8555-555555555555' });
        case 'loginEvents':
          signedIn = true;
          return Response.json({ kind: 'loginEvents', cursor: 1, events: [{ type: 'done' }] });
        case 'signOut':
          signedIn = false;
          return Response.json({ kind: 'ok' });
        default:
          return Response.json({ ...empty, providers: [chatgpt(signedIn)] });
      }
    });
    const { fixture, element, test, button } = await mount();
    const signOut = () => element.querySelector<HTMLButtonElement>('button[aria-label="Sign out of ChatGPT"]');
    const status = () => [...element.querySelectorAll('[role="status"]')].map((item) => item.textContent?.trim());

    test('choose-account')!.click();
    await fixture.whenStable();
    element.querySelector<HTMLButtonElement>('[data-provider="openai-codex"]')!.click();
    await fixture.whenStable();
    button('Sign in')!.click();
    await vi.waitFor(() => expect(element.textContent).toContain('ChatGPT is connected to Build server'));
    await vi.waitFor(() => expect(signOut()).not.toBeNull());
    expect(test('choose-account')).toBeNull();

    signOut()!.click();
    await fixture.whenStable();
    element.querySelector<HTMLButtonElement>('form.cloud-confirm button[type="submit"]')!.click();
    await vi.waitFor(() => expect(status()).toContain('Provider signed out.'));
    expect(element.textContent).not.toContain('is connected');
    expect(element.querySelector('form.cloud-confirm')).toBeNull();
    expect(element.querySelector('[role="group"][aria-label="AI options"]')).not.toBeNull();
    expect(test('choose-account')?.getAttribute('aria-pressed')).toBe('false');
    await vi.waitFor(() => expect(test('model-summary')).toBeNull());
    expect(status()).toContain('Provider signed out.');
  });

  it('opens Advanced options when a saved endpoint is edited and keeps it open after going back', async () => {
    overview = {
      ...empty,
      canSetUpEndpoints: true,
      providers: [connected(endpoint, 'Acme', { methods: [], stored: false })],
    };
    const { fixture, test, advanced, dialog } = await mount();
    expect(advanced()?.open).toBe(false);
    test('edit-endpoint')!.click();
    await fixture.whenStable();
    expect(advanced()?.open).toBe(true);
    expect(dialog()?.textContent).toContain('OpenAI-compatible endpoint');
    test('endpoint-back')!.click();
    await fixture.whenStable();
    expect(dialog()).toBeNull();
    expect(advanced()?.open).toBe(true);
    expect(test('choose-endpoint')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('opens Advanced options when an ACP agent is already the pick', async () => {
    const { advanced, test } = await mount({ agents: [{ id: 'claude', name: 'Claude Code' }], agentId: 'claude' });
    expect(advanced()?.open).toBe(true);
    expect(test('choose-acp')?.getAttribute('aria-pressed')).toBe('true');
    expect(test('choose-acp')?.textContent).toContain('Claude Code');
  });
});
