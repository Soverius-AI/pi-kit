import { Component, input, output, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UiStore } from '@pi-kit/data-access';
import { type CloudPath, type OnboardingStepId, OnboardingStore } from '@pi-kit/onboarding/data';
import type { SetupInfo } from '@pi-kit/protocol';
import { GetModel, KeyWorkflow } from '@pi-kit/settings/api';
import { OnboardingWindow } from './onboarding-window';

// The ways to get a model and the API-key dialog are Settings' own components with their own stores; the screens do not need them.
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

describe('Onboarding › the connect and folder screens', () => {
  const previous = window.piKit;
  const step = signal<OnboardingStepId>('connect');
  const cloud = signal<CloudPath | undefined>(undefined);
  const current = signal<SetupInfo | undefined>(info);
  /** How many models pi has: none shows the ways to connect, one names the model. */
  const models = signal(0);
  const ob = {
    open: () => TestBed.inject(UiStore).onboarding(),
    step,
    cloud,
    card: () => (cloud()?.phase === 'connected' ? 'cloud-done' : cloud() ? 'cloud' : step()),
    cloudHost: () => {
      const path = cloud();
      return path?.phase === 'connected' && path.origin ? new URL(path.origin).host : '';
    },
    loading: () => false,
    closing: signal(false),
    hasModel: () => models() > 0,
    saving: () => false,
    model: () => ({
      options: [{ value: 'p/m', label: 'Example model · p · free' }],
      selected: models() > 0 ? 'p/m' : '',
      hasDefault: models() > 0,
      name: models() > 0 ? 'Example model' : '',
      provider: models() > 0 ? 'p' : '',
    }),
    folder: () => ({ phase: 'idle' }),
    folderPath: () => '',
    openFolder: vi.fn(),
    chooseFolder: vi.fn(),
    setFolderPath: vi.fn(),
    info: current,
    detectError: () => undefined,
    detect: vi.fn(),
    chooseModel: vi.fn(),
    continueToFolder: vi.fn(() => step.set('folder')),
    back: vi.fn(() => step.set('connect')),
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
    step.set('connect');
    cloud.set(undefined);
    current.set(info);
    models.set(0);
    ob.closing.set(false);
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

  it('offers the ways to connect on a machine without a model; Cloud pairing, the diagnostics and skipping stay quiet', () => {
    window.piKit = linkingBridge();
    const { el, q } = render();
    expect(el.querySelector('main')).toBeNull();
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Connect a model');
    expect(el.querySelector('pk-get-model')).not.toBeNull();
    expect(q('model-summary')).toBeNull();
    expect(q('continue')).toBeNull();
    // Cloud pairing is an escape under the ways, not a tile among them.
    const cloud = q('connect-cloud')!;
    expect(cloud.textContent).toContain('Connect to pi-kit Cloud');
    expect(cloud.getAttribute('title')).toBe('I have a setup code or QR code');
    expect(cloud.classList.contains('link')).toBe(true);
    expect(cloud.classList.contains('ob-choice')).toBe(false);
    q('skip-setup')!.click();
    expect(ob.skip).toHaveBeenCalledOnce();
    // Version, PATH, folder, ports, OS and proxy are all behind "Technical details", closed by default.
    const details = q('technical-details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent?.trim()).toBe('Technical details');
    const found = q('found')?.textContent ?? '';
    for (const diagnostic of ['pi 1.3.0', 'on PATH', '~/.pi/agent', ':8080', 'darwin arm64', 'proxy.example.com:3128'])
      expect(found).toContain(diagnostic);
  });

  it('disables the close action on each screen while saving', () => {
    const { fixture, q } = render();
    ob.closing.set(true);
    fixture.detectChanges();
    expect(q('onboarding')?.getAttribute('aria-busy')).toBe('true');
    expect(q('skip-setup')?.matches(':disabled')).toBe(true);
    step.set('folder');
    fixture.detectChanges();
    expect(q('skip-folder')?.matches(':disabled')).toBe(true);
    cloud.set({ phase: 'connected' });
    fixture.detectChanges();
    expect(q('cloud-done-finish')?.matches(':disabled')).toBe(true);
  });

  it('names the model once one answers, with Change and another provider on request, and "Choose a folder" leads on', () => {
    window.piKit = linkingBridge();
    models.set(1);
    const { el, fixture, q } = render();
    expect(q('model-name')?.textContent?.trim()).toBe('Example model');
    expect(q('model-summary')?.textContent).toContain('p');
    expect(q('default-model')).toBeNull();
    expect(el.querySelector('pk-get-model')).toBeNull();
    // No advanced settings here: effort, pins and compaction live in Settings.
    expect(q('advanced-model')).toBeNull();
    expect(q('default-effort')).toBeNull();
    expect(q('pinned-models')).toBeNull();
    q('change-model')!.click();
    fixture.detectChanges();
    const select = q('default-model') as HTMLSelectElement;
    expect(select.value).toBe('p/m');
    select.dispatchEvent(new Event('change'));
    expect(ob.chooseModel).toHaveBeenCalledWith('p/m');
    q('add-provider')!.click();
    fixture.detectChanges();
    expect(el.querySelector('pk-get-model')).not.toBeNull();
    expect(q('continue')?.classList.contains('btn-primary')).toBe(true);
    q('continue')!.click();
    fixture.detectChanges();
    expect(ob.continueToFolder).toHaveBeenCalledOnce();
    expect(q('onboarding')?.getAttribute('data-step')).toBe('folder');
    // The folder screen names the model too; "Change" is the way back to the connect screen.
    expect(q('folder-model')?.textContent).toContain('Example model');
    expect(q('folder-path')).not.toBeNull();
    expect(q('choose-folder')).toBeNull();
    q('scratch-folder')!.click();
    expect(ob.openFolder).toHaveBeenCalledWith(true);
    q('change-model')!.click();
    fixture.detectChanges();
    expect(ob.back).toHaveBeenCalledOnce();
    expect(q('onboarding')?.getAttribute('data-step')).toBe('connect');
    expect(q('model-summary')).not.toBeNull();
    expect(el.querySelector('pk-get-model')).toBeNull();
  });

  it('on the desktop, "Open a project…" leads the folder screen; a typed path and skipping stay behind links', () => {
    window.piKit = { getBackendUrl: async (): Promise<string> => '', showOpenDialog: vi.fn() };
    models.set(1);
    step.set('folder');
    const { fixture, q } = render('nothing');
    expect(q('choose-folder')?.classList.contains('primary')).toBe(true);
    expect(q('folder-path')).toBeNull();
    q('choose-folder')!.click();
    expect(ob.chooseFolder).toHaveBeenCalledOnce();
    q('manual-path')!.click();
    fixture.detectChanges();
    expect(q('folder-path')).not.toBeNull();
    expect(q('manual-path')).toBeNull();
    expect((q('trust-note') as HTMLDetailsElement).open).toBe(false);
    q('skip-folder')!.click();
    expect(ob.finish).toHaveBeenCalledOnce();
  });

  it('keeps Cloud and Skip available during detection', () => {
    window.piKit = linkingBridge();
    current.set(undefined);
    ob.loading = () => true;
    try {
      const { el, q } = render();
      expect(el.querySelector('pk-get-model')).toBeNull();
      expect(el.querySelector('[role="status"]')?.textContent).toContain('Looking at this machine');
      expect(q('technical-details')).toBeNull();
      expect((q('connect-cloud') as HTMLButtonElement).disabled).toBe(false);
      expect(q('skip-setup')).not.toBeNull();
    } finally {
      ob.loading = () => false;
    }
  });

  it('opens the Cloud step inline with Settings’ panel embedded: no Settings dialog, nothing linked, Back returns to the connect screen', async () => {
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
    expect(q('skip-setup')).toBeNull();
    expect(window.piKit?.connectCloudLink).not.toHaveBeenCalled();
    expect(ob.continueToFolder).not.toHaveBeenCalled();
    q('stub-back')!.click();
    fixture.detectChanges();
    expect(ob.leaveCloud).toHaveBeenCalledOnce();
    expect(q('onboarding')?.getAttribute('data-step')).toBe('connect');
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
    expect(q('skip-setup')).not.toBeNull();
    expect(q('connect-cloud')).toBeNull();
  });
});
