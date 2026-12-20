import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UiStore } from '@pi-kit/data-access';
import { OnboardingStore } from '@pi-kit/onboarding/data';
import type { SetupInfo } from '@pi-kit/protocol';
import { GetModel, KeyWorkflow } from '@pi-kit/settings/api';
import type { OnboardingStepId } from '@pi-kit/ui';
import { OnboardingWindow } from './onboarding-window';

// The model cards and the API-key dialog are Settings' own components with their own stores; the Welcome card does not need them.
@Component({ selector: 'pk-get-model', template: '' })
class GetModelStub {}
@Component({ selector: 'pk-key-workflow', template: '' })
class KeyWorkflowStub {}

const info: SetupInfo = {
  os: { platform: 'darwin', arch: 'arm64', release: '25' },
  pi: { version: '1.3.0', source: 'bundled' },
  pathPi: { found: false },
  agentDir: {
    path: '/Users/a/.pi/agent',
    exists: false,
    auth: [],
    hasModelsJson: false,
    hasSettings: false,
    sessionCount: 0,
  },
  providers: [],
  localServers: [],
  needsSetup: true,
  existingSetupWorks: false,
  autoOpenOff: false,
};

describe('Onboarding › Welcome card', () => {
  const previous = window.piKit;
  const step = signal<OnboardingStepId>('welcome');
  const ob = {
    open: () => TestBed.inject(UiStore).onboarding(),
    docked: () => false,
    step,
    steps: () => [{ id: 'welcome', title: 'Welcome', sub: 'What pi-kit found', state: 'now' as const }],
    detecting: () => false,
    info: () => info,
    detectError: () => undefined,
    next: vi.fn(),
    useExisting: vi.fn(),
    skip: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    step.set('welcome');
    TestBed.configureTestingModule({ providers: [{ provide: OnboardingStore, useValue: ob }] });
    TestBed.overrideComponent(OnboardingWindow, {
      remove: { imports: [GetModel, KeyWorkflow] },
      add: { imports: [GetModelStub, KeyWorkflowStub] },
    });
  });

  afterEach(() => {
    window.piKit = previous;
  });

  const render = () => {
    TestBed.inject(UiStore).openOnboarding();
    const fixture = TestBed.createComponent(OnboardingWindow);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, q: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
  };

  it('offers Connect to pi-kit Cloud on the desktop and opens the Cloud connect dialog request without leaving the card', () => {
    const connectCloudLink = vi.fn();
    window.piKit = { getBackendUrl: async () => '', getCloudLink: vi.fn(), connectCloudLink };
    const { fixture, q } = render();
    const ui = TestBed.inject(UiStore);
    expect(q('cloud-path')?.textContent).toContain('pi-kit Cloud');
    expect(q('cloud-path')?.textContent).toContain('choose a model later');
    expect(ui.settings()).toBeNull();
    q('connect-cloud')!.click();
    fixture.detectChanges();
    expect(ui.settings()).toEqual({ tab: 'remote-access', cloudLink: true });
    // The flow is still open on the same card underneath Settings; nothing linked by itself.
    expect(ui.onboarding()).toBe(true);
    expect(q('onboarding')?.getAttribute('data-step')).toBe('welcome');
    expect(q('get-started')).not.toBeNull();
    expect(ob.next).not.toHaveBeenCalled();
    expect(ob.skip).not.toHaveBeenCalled();
    expect(connectCloudLink).not.toHaveBeenCalled();
  });

  it.each([
    ['a browser without the desktop bridge', undefined],
    ['a desktop build whose bridge cannot link Cloud', { getBackendUrl: async () => '' }],
  ])('shows no Cloud path in %s', (_name, bridge) => {
    window.piKit = bridge;
    const { q } = render();
    expect(q('get-started')).not.toBeNull();
    expect(q('cloud-path')).toBeNull();
    expect(q('connect-cloud')).toBeNull();
  });
});
