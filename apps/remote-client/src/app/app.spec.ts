import { Component, ViewContainerRef } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { CloudHeaderPartTemplate, CloudNotices } from '@pi-kit/remote-ui';
import { WorkspaceView } from '@pi-kit/remote-workspace/data';
import { App } from './app';
import { CloudClient } from './routing/cloud-client.testing';
import { CloudNavigation } from './routing/cloud-navigation';

describe('App shell layout', () => {
  const { team, computer, thread } = CloudClient;
  const session = `/teams/${team}/computers/${computer}/sessions/${thread}`;
  let client: CloudClient;
  let fixture: ComponentFixture<App>;
  let element: HTMLElement;
  let view: WorkspaceView;

  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 3; turn++) {
      await CloudClient.settle();
      await fixture.whenStable();
    }
  };
  const start = async (url: string): Promise<void> => {
    client = new CloudClient();
    client.signIn();
    TestBed.inject(CloudNavigation).start();
    view = TestBed.inject(WorkspaceView);
    fixture = TestBed.createComponent(App);
    element = fixture.nativeElement;
    await client.open(url);
    await settle();
  };
  const press = async (key: string, modifiers: KeyboardEventInit = { ctrlKey: true }): Promise<KeyboardEvent> => {
    const event = new KeyboardEvent('keydown', { key, cancelable: true, ...modifiers });
    window.dispatchEvent(event);
    await settle();
    return event;
  };
  const query = (selector: string): HTMLElement | null => element.querySelector<HTMLElement>(selector);
  const toggle = (): HTMLElement | null => query('aside.rail button.rail-toggle');
  const narrow = (): void => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (media: string) =>
        ({
          matches: true,
          media,
          onchange: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );
  };

  beforeAll(() => Promise.all([import('./desktop-workspace-nav'), import('./mobile-workspace-nav')]), 60_000);
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    fixture.destroy();
    client.dispose();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('shows the navigation expanded with a switch that says what it does', async () => {
    await start(session);

    expect(query('.console')?.className).toBe('console');
    expect(query('aside.rail')?.classList.contains('collapsed')).toBe(false);
    expect(query('header.topbar button')).toBeNull();
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
    expect(toggle()?.getAttribute('aria-label')).toBe('Hide sidebar');
    expect(toggle()?.getAttribute('title')).toMatch(/^Hide sidebar \((⌘|Ctrl\+)B\)$/);
  });

  it('puts the page name, as the only heading, and what the page offers into the one header row', async () => {
    @Component({
      imports: [CloudHeaderPartTemplate],
      template: `
        <ng-template pkCloudHeader="details"><span class="state">Computer connected</span></ng-template>
        <ng-template pkCloudHeader="actions"><button type="button" class="more">More</button></ng-template>
      `,
    })
    class Offer {}
    await start(session);
    view.enter(computer, thread);
    await settle();

    expect([...element.querySelectorAll('h1')].map((heading) => heading.textContent?.trim())).toEqual(['Mac Studio']);
    expect(query('header.topbar .breadcrumb')?.textContent).toContain('Studio');
    expect(query('header.topbar .account-role')?.textContent?.trim().toLowerCase()).toBe('owner');
    expect(query('header.topbar .topbar-details')).toBeNull();

    const offer = fixture.debugElement.injector.get(ViewContainerRef).createComponent(Offer);
    await settle();
    expect(query('header.topbar .topbar-details .state')?.textContent).toBe('Computer connected');
    expect(query('header.topbar .topbar-actions .more')).not.toBeNull();

    offer.destroy();
    await settle();
    expect(query('header.topbar .state')).toBeNull();
    expect(query('header.topbar .more')).toBeNull();

    await client.open('/fleet');
    await settle();
    expect([...element.querySelectorAll('h1')].map((heading) => heading.textContent?.trim())).toEqual(['Fleet']);
    await client.open(`/teams/${team}/settings/members`);
    await settle();
    expect(query('header.topbar h1')?.textContent?.trim()).toBe('Team settings');
  });

  it('collapses the navigation to the rail by the switch and by the shortcut, and remembers it', async () => {
    await start(session);

    toggle()?.click();
    await settle();
    expect(query('.console')?.classList.contains('rail-collapsed')).toBe(true);
    expect(query('aside.rail')?.classList.contains('collapsed')).toBe(true);
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle()?.getAttribute('aria-label')).toBe('Show sidebar');
    expect(localStorage.getItem('pi-kit.cloud.sidebar-collapsed')).toBe('on');

    expect((await press('b')).defaultPrevented).toBe(true);
    expect(query('aside.rail')?.classList.contains('collapsed')).toBe(false);
    expect((await press('B', { metaKey: true })).defaultPrevented).toBe(true);
    expect(query('aside.rail')?.classList.contains('collapsed')).toBe(true);
    expect((await press('b', { ctrlKey: true, shiftKey: true })).defaultPrevented).toBe(false);
    expect((await press('b', {})).defaultPrevented).toBe(false);
    expect(query('aside.rail')?.classList.contains('collapsed')).toBe(true);
  });

  it('starts with the rail when the browser remembers it collapsed', async () => {
    localStorage.setItem('pi-kit.cloud.sidebar-collapsed', 'on');
    await start('/fleet');

    expect(query('aside.rail')?.classList.contains('collapsed')).toBe(true);
    expect(toggle()?.getAttribute('aria-label')).toBe('Show sidebar');
  });

  it('hides the navigation and the top bar while a session fills the tab, and keeps notices', async () => {
    await start(session);
    view.offerFocus(computer, false);
    TestBed.inject(CloudNotices).show({ key: 'cloud.workspace.shell.computerGone' });

    expect((await press('.')).defaultPrevented).toBe(true);
    expect(query('.console')?.classList.contains('focused')).toBe(true);
    expect(query('aside.rail')).toBeNull();
    expect(query('header.topbar')).toBeNull();
    expect(query('main.page .notice')?.textContent).toContain('This computer is no longer available.');
    expect(query('main.page pk-cloud-test-page')).not.toBeNull();

    expect((await press('b')).defaultPrevented).toBe(false);
    expect((await press('Escape', {})).defaultPrevented).toBe(false);
    expect(query('.console')?.classList.contains('focused')).toBe(true);

    await press('.');
    expect(query('.console')?.classList.contains('focused')).toBe(false);
    expect(query('aside.rail')).not.toBeNull();
    expect(query('header.topbar')).not.toBeNull();
  });

  it('keeps the navigation hidden in focus whatever its collapse state, and brings it back as it was', async () => {
    localStorage.setItem('pi-kit.cloud.sidebar-collapsed', 'on');
    localStorage.setItem('pi-kit.cloud.focus', 'on');
    await start(session);
    expect(query('aside.rail')?.classList.contains('collapsed')).toBe(true);

    view.offerFocus(computer, false);
    await settle();
    expect(query('aside.rail')).toBeNull();
    expect(query('.console')?.classList.contains('focused')).toBe(true);

    view.offerFocus('', false);
    await settle();
    expect(query('.console')?.classList.contains('focused')).toBe(false);
    expect(query('aside.rail')?.classList.contains('collapsed')).toBe(true);
  });

  it('ignores the focus shortcut where no session can fill the tab', async () => {
    await start('/fleet');

    expect((await press('.')).defaultPrevented).toBe(false);
    expect(query('.console')?.classList.contains('focused')).toBe(false);
    expect(localStorage.getItem('pi-kit.cloud.focus')).toBeNull();
  });

  it('leaves the compact layout as it is: no switch, no rail, no shortcuts', async () => {
    localStorage.setItem('pi-kit.cloud.sidebar-collapsed', 'on');
    localStorage.setItem('pi-kit.cloud.focus', 'on');
    narrow();
    await start(session);
    view.offerFocus(computer, true);
    await settle();

    expect(query('.console')?.className).toBe('console mobile-console has-mobile-tabs');
    expect(query('pk-mobile-workspace-nav')).not.toBeNull();
    expect(query('aside.rail')).toBeNull();
    expect(query('header.topbar')).toBeNull();
    expect((await press('b')).defaultPrevented).toBe(false);
    expect((await press('.')).defaultPrevented).toBe(false);
    expect(localStorage.getItem('pi-kit.cloud.sidebar-collapsed')).toBe('on');
  });
});
