import { Component, input, output, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UiStore } from '@pi-kit/data-access';
import { type CloudPath, OnboardingStore } from '@pi-kit/onboarding/data';
import type { SetupInfo } from '@pi-kit/protocol';
import { GetModel, KeyWorkflow } from '@pi-kit/settings/api';
import type { OnboardingStepId } from '@pi-kit/ui';
import { OnboardingWindow } from './onboarding-window';

// The model cards and the API-key dialog are Settings' own components with their own stores; the Welcome card does not need them.
@Component({ selector: 'pk-get-model', template: '' })
class GetModelStub {}
@Component({ selector: 'pk-key-workflow', template: '' })
class KeyWorkflowStub {}
/** Stands in for Settings' `pk-cloud-link`: what the onboarding binds of it, and two buttons that fire its outputs. */
@Component({
  selector: 'pk-cloud-link-stub',
  template: `
    <p data-testid="cloud-link-stub">{{ embedded() ? 'embedded' : 'section' }}</p>
    <button type="button" data-testid="stub-back" (click)="dismissed.emit()">Back</button>
    <button type="button" data-testid="stub-linked" (click)="changed.emit()">Connected</button>
  `,
})
class CloudLinkStub {
  readonly embedded = input(false);
  readonly changed = output();
  readonly dismissed = output();
}

@Component({
  imports: [OnboardingWindow, CloudLinkStub],
  template: `
    <pk-onboarding #setup>
      <ng-template>
        <pk-cloud-link-stub [embedded]="true" (changed)="setup.ob.cloudLinked()" (dismissed)="setup.ob.leaveCloud()" />
      </ng-template>
    </pk-onboarding>
  `,
})
class SetupHost {}

const info: SetupInfo = {
  os: { platform: 'darwin', arch: 'arm64', release: '25' },
  pi: { version: '1.3.0', source: 'bundled' },
  pathPi: { found: true, path: '/usr/local/bin/pi', version: '1.2.0' },
  agentDir: {
    path: '/Users/a/.pi/agent',
    exists: false,
    auth: [],
    hasModelsJson: false,
    hasSettings: false,
    sessionCount: 0,
  },
  providers: [],
  localServers: [{ kind: 'llama-swap', name: 'llama-swap', baseUrl: 'http://127.0.0.1:8080/v1', models: ['gemma'] }],
  needsSetup: true,
  existingSetupWorks: false,
  autoOpenOff: false,
  proxy: 'proxy.example.com:3128',
};

describe('Onboarding › Welcome card', () => {
  const previous = window.piKit;
  const step = signal<OnboardingStepId>('welcome');
  const cloud = signal<CloudPath | undefined>(undefined);
  const current = signal<SetupInfo | undefined>(info);
  const ob = {
    open: () => TestBed.inject(UiStore).onboarding(),
    docked: () => false,
    step,
    cloud,
    card: () => (cloud()?.phase === 'connected' ? 'cloud-done' : cloud() ? 'cloud' : step()),
    cloudHost: () => {
      const path = cloud();
      return path?.phase === 'connected' && path.origin ? new URL(path.origin).host : '';
    },
    steps: () => [{ id: 'welcome', title: 'Welcome', sub: 'What pi-kit found', state: 'now' as const }],
    detecting: () => false,
    info: current,
    detectError: () => undefined,
    next: vi.fn(),
    useExisting: vi.fn(),
    skip: vi.fn(),
    finish: vi.fn(),
    startCloud: vi.fn(() => cloud.set({ phase: 'connect' })),
    leaveCloud: vi.fn(() => cloud.set(undefined)),
    cloudLinked: vi.fn(async () => cloud.set({ phase: 'connected', origin: 'https://cloud.example.com:8443' })),
    openCloud: vi.fn(),
  };
  const linkingBridge = () => ({
    getBackendUrl: async (): Promise<string> => '',
    getCloudLink: vi.fn(),
    connectCloudLink: vi.fn(),
    openCloudWorkspace: vi.fn(),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    step.set('welcome');
    cloud.set(undefined);
    current.set(info);
    TestBed.configureTestingModule({ providers: [{ provide: OnboardingStore, useValue: ob }] });
    TestBed.overrideComponent(OnboardingWindow, {
      remove: { imports: [GetModel, KeyWorkflow] },
      add: { imports: [GetModelStub, KeyWorkflowStub] },
    });
  });

  afterEach(() => {
    window.piKit = previous;
  });

  const render = (panel: 'panel' | 'nothing' = 'panel') => {
    const ui = TestBed.inject(UiStore);
    ui.openOnboarding();
    const fixture = panel === 'panel' ? TestBed.createComponent(SetupHost) : TestBed.createComponent(OnboardingWindow);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const until = (id: string) =>
      vi.waitFor(() => {
        fixture.detectChanges();
        expect(q(id)).not.toBeNull();
      });
    return { fixture, el, q, until, ui };
  };

  it('asks how to get started with two distinct paths and keeps the diagnostics under a closed Technical details', () => {
    window.piKit = linkingBridge();
    const { el, q } = render();
    expect(el.querySelector('h1')?.textContent).toContain('Welcome to pi-kit');
    expect(el.textContent).toContain('How would you like to get started?');
    expect(q('connect-cloud')?.textContent).toContain('Connect to pi-kit Cloud');
    expect(q('connect-cloud')?.textContent).toContain('I have a setup code or QR code');
    expect(q('get-started')?.textContent).toContain('Set up on this computer');
    expect(q('get-started')?.textContent).toContain('Get started locally');
    expect(q('existing-setup')).toBeNull();
    // Version, PATH, folder, ports, OS and proxy are all behind "Technical details", closed by default.
    const details = q('technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent?.trim()).toBe('Technical details');
    const found = q('found')?.textContent ?? '';
    for (const diagnostic of ['pi 1.3.0', 'on PATH', '~/.pi/agent', ':8080', 'darwin arm64', 'proxy.example.com:3128'])
      expect(found).toContain(diagnostic);
    const choices = el.querySelector('.ob-choices') as HTMLElement;
    expect(choices.textContent).not.toContain('darwin');
    q('get-started')!.click();
    expect(ob.next).toHaveBeenCalledOnce();
    expect(ob.useExisting).not.toHaveBeenCalled();
  });

  it('keeps the fast path for a pi setup that already works, beside the two paths', () => {
    window.piKit = linkingBridge();
    current.set({
      ...info,
      existingSetupWorks: true,
      needsSetup: false,
      providers: [{ id: 'openrouter', name: 'OpenRouter', models: 3 }],
      agentDir: { ...info.agentDir, exists: true, sessionCount: 2 },
    });
    const { q } = render();
    expect(q('existing-setup')?.textContent).toContain('Your pi setup already works.');
    expect(q('existing-setup')?.textContent).toContain('1 provider');
    expect(q('get-started')).not.toBeNull();
    expect(q('connect-cloud')).not.toBeNull();
    q('use-existing')!.click();
    expect(ob.useExisting).toHaveBeenCalledOnce();
    expect(ob.next).not.toHaveBeenCalled();
  });

  it('waits for detection before the local path and says so, with no Technical details yet', () => {
    window.piKit = linkingBridge();
    current.set(undefined);
    ob.detecting = () => true;
    try {
      const { el, q } = render();
      expect((q('get-started') as HTMLButtonElement).disabled).toBe(true);
      expect(el.querySelector('[role="status"]')?.textContent).toContain('Looking at this machine');
      expect(q('technical-details')).toBeNull();
      expect((q('connect-cloud') as HTMLButtonElement).disabled).toBe(false);
    } finally {
      ob.detecting = () => false;
    }
  });

  it('opens the Cloud step inline with Settings’ panel embedded: no Settings dialog, nothing linked, Back returns to Welcome', async () => {
    window.piKit = linkingBridge();
    const { fixture, q, until, ui } = render();
    q('connect-cloud')!.click();
    fixture.detectChanges();
    expect(ob.startCloud).toHaveBeenCalledOnce();
    expect(q('onboarding')?.getAttribute('data-step')).toBe('cloud');
    expect(ui.settings()).toBeNull();
    expect(ui.onboarding()).toBe(true);
    await until('cloud-link-stub');
    expect(q('cloud-link-stub')?.textContent).toBe('embedded');
    // The card has its title only; the panel carries the field hints, so nothing is said twice.
    expect(fixture.nativeElement.querySelector('.ob-card .lead')).toBeNull();
    expect(q('get-started')).toBeNull();
    expect(window.piKit?.connectCloudLink).not.toHaveBeenCalled();
    expect(ob.next).not.toHaveBeenCalled();
    q('stub-back')!.click();
    fixture.detectChanges();
    expect(ob.leaveCloud).toHaveBeenCalledOnce();
    expect(q('onboarding')?.getAttribute('data-step')).toBe('welcome');
    expect(q('cloud-link-stub')).toBeNull();
    expect(ui.settings()).toBeNull();
    // Coming back renders the panel again (the chunk is loaded once).
    q('connect-cloud')!.click();
    await until('cloud-link-stub');
  });

  it('shows "You’re connected!" with the Cloud actually linked once the panel linked this computer, then Done ends the flow', async () => {
    window.piKit = linkingBridge();
    const { fixture, q, until, ui } = render();
    q('connect-cloud')!.click();
    await until('cloud-link-stub');
    q('stub-linked')!.click();
    expect(ob.cloudLinked).toHaveBeenCalledOnce();
    await until('cloud-done');
    expect(q('onboarding')?.getAttribute('data-step')).toBe('cloud-done');
    expect(fixture.nativeElement.querySelector('h1')?.textContent).toContain('You’re connected!');
    expect(q('cloud-done-lead')?.textContent).toContain('cloud.example.com:8443');
    expect(q('cloud-done')?.textContent?.trim()).toBe('Return to your Cloud tab and choose Continue.');
    expect(q('cloud-link-stub')).toBeNull();
    expect(ui.settings()).toBeNull();
    // Done is the only button; the way back to Cloud is a subtle text link for a lost tab.
    expect(q('open-cloud')?.textContent).toContain('Lost the tab? Open pi-kit Cloud');
    expect(q('open-cloud')?.classList.contains('btn')).toBe(false);
    expect(q('open-cloud')?.classList.contains('link')).toBe(true);
    expect(q('cloud-done-finish')?.classList.contains('btn-primary')).toBe(true);
    q('open-cloud')!.click();
    expect(ob.openCloud).toHaveBeenCalledOnce();
    q('cloud-done-finish')!.click();
    expect(ob.finish).toHaveBeenCalledOnce();
    expect(ui.settings()).toBeNull();
  });

  it('offers no "Open pi-kit Cloud" when the bridge cannot open it or the linked Cloud is not known yet', async () => {
    window.piKit = { getBackendUrl: async (): Promise<string> => '', getCloudLink: vi.fn(), connectCloudLink: vi.fn() };
    ob.cloudLinked.mockImplementationOnce(async () => cloud.set({ phase: 'connected' }));
    const { fixture, q } = render();
    q('connect-cloud')!.click();
    fixture.detectChanges();
    q('stub-linked')!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(q('cloud-done')).not.toBeNull();
    });
    expect(q('cloud-done-lead')?.textContent).toContain('linked to pi-kit Cloud');
    expect(q('open-cloud')).toBeNull();
    expect(q('cloud-done-finish')).not.toBeNull();
  });

  it.each([
    ['a browser without the desktop bridge', undefined, 'panel'],
    ['a desktop build whose bridge cannot link Cloud', { getBackendUrl: async (): Promise<string> => '' }, 'panel'],
    ['a desktop without a Cloud form', linkingBridge(), 'nothing'],
  ] as const)('shows no Cloud path in %s', (_name, bridge, panel) => {
    window.piKit = bridge;
    const { q } = render(panel);
    expect(q('get-started')).not.toBeNull();
    expect(q('connect-cloud')).toBeNull();
  });
});
