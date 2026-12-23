import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LocalServer, ProviderInfo } from '@pi-kit/protocol';
import { ProviderCardsStore } from '@pi-kit/settings/data';
import { GetModel } from './get-model';
import { LocalRuntimeWizard } from './local-runtime-wizard';
import { LoginFlow } from './login-flow';

// The sign-in progress and the local runtime wizard read Settings' own stores; the ways to get a model only place them.
@Component({ selector: 'pk-login-flow', template: '' })
class LoginFlowStub {}
@Component({ selector: 'pk-local-runtime-wizard', template: '' })
class LocalRuntimeWizardStub {}

const provider = (over: Partial<ProviderInfo> & Pick<ProviderInfo, 'id' | 'name' | 'methods'>): ProviderInfo => ({
  configured: false,
  stored: false,
  ...over,
});
const ollama: LocalServer = {
  kind: 'ollama',
  name: 'Ollama',
  baseUrl: 'http://127.0.0.1:11434/v1',
  models: ['m', 'n'],
};
const llamaSwap: LocalServer = {
  kind: 'llama-swap',
  name: 'llama-swap',
  baseUrl: 'http://127.0.0.1:8080/v1',
  models: ['a'],
};

// The assertions are structural (test ids, classes, option values, ARIA state): the English copy is reworded independently of this component.
describe('GetModel › the ways to get a model', () => {
  const servers = signal<LocalServer[]>([]);
  const accounts = signal<ProviderInfo[]>([]);
  const statuses = signal<{ subscription: string[]; key: string[]; local: string[] }>({
    subscription: [],
    key: [],
    local: [],
  });
  const account = signal('');
  const local = signal<{ phase: 'idle' | 'testing' | 'saving'; error?: string }>({ phase: 'idle' });
  const cards = {
    servers,
    accounts,
    statuses,
    account,
    local,
    localUrl: signal(''),
    detecting: signal(false),
    saveLocal: vi.fn(),
    setAccount: vi.fn((id: string) => account.set(id)),
    signInAccount: vi.fn(),
    addKey: vi.fn(),
    setLocalUrl: vi.fn(),
    testLocal: vi.fn(),
    detect: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    servers.set([]);
    accounts.set([]);
    statuses.set({ subscription: [], key: [], local: [] });
    account.set('');
    local.set({ phase: 'idle' });
    TestBed.configureTestingModule({ providers: [{ provide: ProviderCardsStore, useValue: cards }] });
    TestBed.overrideComponent(GetModel, {
      remove: { imports: [LoginFlow, LocalRuntimeWizard] },
      add: { imports: [LoginFlowStub, LocalRuntimeWizardStub] },
    });
  });

  const render = () => {
    const fixture = TestBed.createComponent(GetModel);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { fixture, el, q };
  };

  it('leads with the local server this machine runs, Ollama before others, and adds it in one click', () => {
    servers.set([llamaSwap, ollama]);
    accounts.set([provider({ id: 'openai', name: 'OpenAI', methods: ['oauth'] })]);
    const { el, q } = render();
    const primary = q('use-local')!;
    expect(primary.classList.contains('primary')).toBe(true);
    // The product and where it answers come from the server, not from copy.
    expect(primary.textContent).toContain('Ollama');
    expect(primary.textContent).toContain(':11434');
    expect(primary.textContent).not.toContain(':8080');
    primary.click();
    expect(cards.saveLocal).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:11434/v1');
    // The other ways are a quiet list under it; nothing is open until it is chosen.
    expect(el.querySelectorAll('.ob-choice')).toHaveLength(1);
    for (const id of ['choose-account', 'add-key-card', 'local-more'])
      expect(q(id)?.classList.contains('ob-way')).toBe(true);
    expect(q('account-panel')).toBeNull();
    expect(q('local-panel')).toBeNull();
  });

  it('leads with signing in when nothing local answers; the picker lists every provider that can, none singled out', () => {
    accounts.set([
      provider({ id: 'radius', name: 'Radius', methods: ['oauth', 'api_key'] }),
      provider({ id: 'openai', name: 'OpenAI', methods: ['oauth'], subscription: true, configured: true }),
    ]);
    const { el, fixture, q } = render();
    expect(q('use-local')).toBeNull();
    const primary = q('choose-account')!;
    expect(primary.classList.contains('primary')).toBe(true);
    expect(primary.getAttribute('aria-expanded')).toBe('false');
    expect(q('account-panel')).toBeNull();
    // No provider has a row, a badge or a recommendation of its own; provider names appear only inside the picker.
    expect(q('radius-sign-in')).toBeNull();
    expect(el.querySelectorAll('.ob-choice')).toHaveLength(1);
    expect(el.textContent).not.toMatch(/radius|recommended/i);
    primary.click();
    fixture.detectChanges();
    expect(primary.getAttribute('aria-expanded')).toBe('true');
    const picker = q('account-picker') as HTMLSelectElement;
    // A placeholder, then pi's providers in pi's order.
    expect([...picker.options].map((o) => o.value)).toEqual(['', 'radius', 'openai']);
    expect(picker.options[0].disabled).toBe(true);
    expect(picker.options[1].textContent?.trim()).toBe('Radius');
    expect(picker.options[2].textContent).toContain('OpenAI');
    expect(picker.options[2].textContent?.trim().length).toBeGreaterThan('OpenAI'.length);
    expect((q('account-sign-in') as HTMLButtonElement).disabled).toBe(true);
    picker.value = 'radius';
    picker.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(cards.setAccount).toHaveBeenCalledWith('radius');
    expect((q('account-sign-in') as HTMLButtonElement).disabled).toBe(false);
    q('account-panel')!.dispatchEvent(new Event('submit'));
    expect(cards.signInAccount).toHaveBeenCalledOnce();
    primary.click();
    fixture.detectChanges();
    expect(primary.getAttribute('aria-expanded')).toBe('false');
    expect(q('account-panel')).toBeNull();
  });

  it('opens the API-key workflow, never a key field here', () => {
    const { el, q } = render();
    q('add-key-card')!.click();
    expect(cards.addKey).toHaveBeenCalledOnce();
    expect(el.querySelector('input[type="password"]')).toBeNull();
  });

  it('lists what is already connected and reveals the local server controls on request', () => {
    statuses.set({
      subscription: ['OpenAI signed in, 1 model'],
      key: [],
      local: ['llama-swap configured in models.json, 2 models'],
    });
    const { el, fixture, q } = render();
    expect([...el.querySelectorAll('[data-testid="card-status"]')].map((n) => n.textContent?.trim())).toEqual([
      'OpenAI signed in, 1 model',
      'llama-swap configured in models.json, 2 models',
    ]);
    expect(q('local-panel')).toBeNull();
    q('local-more')!.click();
    fixture.detectChanges();
    expect(q('local-more')?.getAttribute('aria-expanded')).toBe('true');
    expect(q('local-panel')).not.toBeNull();
    expect(q('local-url')).not.toBeNull();
    expect(q('local-test')).not.toBeNull();
    expect(q('detect-again')).not.toBeNull();
    expect(el.querySelector('pk-local-runtime-wizard')).not.toBeNull();
    q('local-more')!.click();
    fixture.detectChanges();
    expect(q('local-panel')).toBeNull();
  });

  it('says why a detected server could not be added, beside the way that failed', () => {
    servers.set([ollama]);
    local.set({ phase: 'idle', error: 'The server lists no model.' });
    const { q } = render();
    expect(q('local-error')?.textContent).toContain('The server lists no model.');
    expect(q('local-panel')).toBeNull();
  });
});
