import { Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ARTIFACT_VIEWS, BrowserStore, type ArtifactView } from '@pi-kit/artifacts/data';
import { ChatStore } from '@pi-kit/chat/api';
import { emptyBrowserState } from '@pi-kit/protocol';
import { ThreadsStore } from '@pi-kit/threads/api';
import { ArtifactsPanel } from './artifacts-panel';
import { PreviewPolicy } from './preview-policy';

describe('browser artifact viewport', () => {
  const layout = vi.fn(async () => undefined);
  const page = signal({ ...emptyBrowserState('a', true), open: true, url: 'http://localhost:3000/' });
  const act = vi.fn(async () => undefined);
  const watch = vi.fn();
  beforeEach(() => {
    page.set({ ...emptyBrowserState('a', true), open: true, url: 'http://localhost:3000/' });
    act.mockClear();
    watch.mockClear();
    layout.mockClear();
    window.piKit = { getBackendUrl: async () => '', setBrowserViewport: layout };
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {
          /* layout is driven by the frame callback */
        }
        disconnect() {
          /* no native observer in jsdom */
        }
      },
    );
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
    TestBed.configureTestingModule({
      providers: [
        { provide: ThreadsStore, useValue: { selectedId: signal('a') } },
        { provide: ChatStore, useValue: { addImages: vi.fn() } },
        {
          provide: PreviewPolicy,
          useValue: { ready: signal(false), external: () => undefined, resolve: () => ({ blocked: 'pending' }) },
        },
      ],
    });
    TestBed.overrideComponent(ArtifactsPanel, {
      set: {
        providers: [
          {
            provide: BrowserStore,
            useValue: {
              page,
              threadId: signal('a'),
              busy: signal(false),
              error: signal(undefined),
              watch,
              act,
            },
          },
        ],
      },
    });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    delete window.piKit;
    vi.unstubAllGlobals();
  });

  it('uses iframe mode outside Electron without polling or calling the native browser', async () => {
    delete window.piKit;
    const fixture = TestBed.createComponent(ArtifactsPanel);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).querySelector('pk-iframe-preview-panel')).not.toBeNull();
    expect(watch).not.toHaveBeenCalled();
    expect(layout).not.toHaveBeenCalled();
    expect(act).not.toHaveBeenCalled();
  });

  it('keeps an edited address and the native viewport stable across state polls', async () => {
    const fixture = TestBed.createComponent(ArtifactsPanel);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    await vi.waitFor(() =>
      expect(layout).toHaveBeenCalledWith(expect.objectContaining({ bounds: expect.any(Object) })),
    );
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '[aria-label="Browser address"]',
    );
    if (!input) throw new Error('Missing address field');
    input.value = 'http://localhost:4000/new-page';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    const before = layout.mock.calls.length;
    page.set({ ...page(), title: 'An updated page title' });
    await fixture.whenStable();
    expect(input.value).toBe('http://localhost:4000/new-page');
    expect(layout).toHaveBeenCalledTimes(before);
    (fixture.nativeElement as HTMLElement)
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await fixture.whenStable();
    expect(act).toHaveBeenCalledWith({ action: 'navigate', url: 'http://localhost:4000/new-page' });
    page.set({ ...page(), url: 'http://localhost:4000/new-page' });
    await fixture.whenStable();
    expect(input.value).toBe('http://localhost:4000/new-page');
  });

  it.each(['suspended', 'resizing'])(
    'detaches the native browser while %s and when the panel closes',
    async (input) => {
      const fixture = TestBed.createComponent(ArtifactsPanel);
      fixture.autoDetectChanges();
      await fixture.whenStable();
      await vi.waitFor(() =>
        expect(layout).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 'a', bounds: expect.any(Object) })),
      );
      fixture.componentRef.setInput(input, true);
      await fixture.whenStable();
      expect(layout).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 'a', bounds: null }));
      fixture.componentRef.setInput(input, false);
      await fixture.whenStable();
      await vi.waitFor(() =>
        expect(layout).toHaveBeenLastCalledWith(expect.objectContaining({ bounds: expect.any(Object) })),
      );
      fixture.destroy();
      expect(layout).toHaveBeenLastCalledWith(expect.objectContaining({ bounds: null }));
    },
  );

  describe('other views', () => {
    @Component({ selector: 'pk-test-artifact-view', template: `<p data-testid="test-view">{{ visible() }}</p>` })
    class TestView {
      readonly visible = input(true);
    }
    const offered = signal(false);
    const view: ArtifactView = {
      id: 'devices',
      label: 'mobileDevices.view.title',
      visible: offered,
      load: async () => TestView,
    };

    beforeEach(() => {
      offered.set(false);
      TestBed.configureTestingModule({ providers: [{ provide: ARTIFACT_VIEWS, multi: true, useValue: view }] });
    });

    it('keeps the plain browser heading while no other view is offered', () => {
      const fixture = TestBed.createComponent(ArtifactsPanel);
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      expect(element.querySelector('[data-testid=artifact-views]')).toBeNull();
      expect(element.querySelector('.chip')?.textContent).toContain('Browser');
    });

    it('offers a view once it is available, shows it in place of the browser and hides the native page', async () => {
      const fixture = TestBed.createComponent(ArtifactsPanel);
      fixture.detectChanges();
      offered.set(true);
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      expect(element.querySelector('[data-testid=artifact-views]')).not.toBeNull();
      expect(element.querySelector('.browser-toolbar')).not.toBeNull();
      await vi.waitFor(() => expect(layout).toHaveBeenCalled());
      layout.mockClear();
      element.querySelector<HTMLButtonElement>('[data-testid=artifact-view-devices]')?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(element.querySelector('[data-testid=test-view]')?.textContent).toBe('true');
      expect(element.querySelector('.browser-toolbar')).toBeNull();
      expect(element.querySelector('[data-testid=preview-auto-open]')).toBeNull();
      expect(layout).toHaveBeenLastCalledWith(expect.objectContaining({ bounds: null }));
      fixture.componentRef.setInput('suspended', true);
      fixture.detectChanges();
      expect(element.querySelector('[data-testid=test-view]')?.textContent).toBe('false');
    });

    it('falls back to the browser when the view shown stops being offered', async () => {
      offered.set(true);
      const fixture = TestBed.createComponent(ArtifactsPanel);
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      element.querySelector<HTMLButtonElement>('[data-testid=artifact-view-devices]')?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      offered.set(false);
      fixture.detectChanges();
      expect(element.querySelector('[data-testid=test-view]')).toBeNull();
      expect(element.querySelector('.browser-toolbar')).not.toBeNull();
    });
  });
});
