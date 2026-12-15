import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteCloud } from '@pi-kit/remote-protocol';
import { DesktopWorkspaceNav } from './desktop-workspace-nav';

describe('DesktopWorkspaceNav', () => {
  const account: RemoteCloud = {
    subject: 'alice',
    displayName: 'Ada Lovelace',
    personal: false,
    canCreateTeam: true,
    teams: [
      { id: '11111111-1111-4111-8111-111111111111', name: 'Studio', role: 'owner' },
      { id: '22222222-2222-4222-8222-222222222222', name: 'Lab', role: 'viewer' },
    ],
    remotes: [],
  };
  let fixture: ComponentFixture<DesktopWorkspaceNav>;
  let element: HTMLElement;

  const show = async (collapsed: boolean, page: 'activity' | 'fleet' | 'workspace' | 'settings' = 'fleet') => {
    fixture.componentRef.setInput('account', account);
    fixture.componentRef.setInput('selectedTeam', account.teams[0].id);
    fixture.componentRef.setInput('page', page);
    fixture.componentRef.setInput('hasTeam', true);
    fixture.componentRef.setInput('securityUrl', 'https://id.example.com/account');
    fixture.componentRef.setInput('collapsed', collapsed);
    await fixture.whenStable();
  };
  const named = (name: string): HTMLElement | undefined =>
    [...element.querySelectorAll<HTMLElement>('aside :is(button, a)')].find(
      (control) => (control.getAttribute('aria-label') ?? control.textContent?.trim()) === name,
    );
  const destinations = ['Sessions', 'Fleet', 'Workspace', 'Team settings'];
  const profile = () => element.querySelector<HTMLElement>('#cloud-profile-panel[popover="auto"]');

  beforeEach(() => {
    localStorage.clear();
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement): void {
        this.setAttribute('open', '');
      },
      close(this: HTMLDialogElement): void {
        this.removeAttribute('open');
      },
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: CloudPlatform, useClass: WebCloudPlatform }] });
    fixture = TestBed.createComponent(DesktopWorkspaceNav);
    element = fixture.nativeElement;
  });

  it('shows the signed-in name, labeled footer controls, team picker and language while expanded', async () => {
    await show(false);

    expect(element.querySelector('aside')?.classList.contains('collapsed')).toBe(false);
    expect(element.querySelector('.rail-user-name')?.textContent).toBe('Ada Lovelace');
    expect(element.querySelector('.rail-avatar')?.textContent?.trim()).toBe('AL');
    expect(named('Create team')?.title).toBe('Create team');
    for (const name of destinations) expect(named(name)?.textContent?.trim()).toBe(name);
    expect(element.querySelectorAll('aside nav .rail-link[title]')).toHaveLength(0);
    expect(named('Fleet')?.getAttribute('aria-current')).toBe('page');
    expect(named('Workspace')?.getAttribute('aria-current')).toBeNull();
    expect(element.querySelector('aside select[aria-label="Workspace team"]')).not.toBeNull();
    expect(element.querySelector('.profile-button')?.getAttribute('popovertarget')).toBe(profile()?.id);
    expect(profile()?.querySelector('pk-language-switch')).toBeTruthy();
    for (const name of ['Account', 'Account security', 'Sign out'])
      expect(profile()?.contains(named(name)!)).toBe(true);
    expect(element.querySelector('aside')?.textContent).toContain('pi-kit Cloud');
    expect(named('Workspace team')).toBeUndefined();
  });

  it('collapses and expands from a round switch on the sidebar edge', async () => {
    let toggles = 0;
    fixture.componentInstance.toggled.subscribe(() => toggles++);
    fixture.componentRef.setInput('toggleLabel', 'Hide sidebar');
    fixture.componentRef.setInput('toggleHint', 'Hide sidebar (Ctrl+B)');
    await show(false);

    const expanded = element.querySelector<HTMLButtonElement>('aside button.rail-toggle');
    expect(expanded?.getAttribute('aria-label')).toBe('Hide sidebar');
    expect(expanded?.getAttribute('aria-expanded')).toBe('true');
    expect(expanded?.title).toBe('Hide sidebar (Ctrl+B)');
    expect(expanded?.querySelector('pk-icon')?.getAttribute('name')).toBe('chevron-left');
    expanded?.click();
    expect(toggles).toBe(1);

    fixture.componentRef.setInput('toggleLabel', 'Show sidebar');
    await show(true);
    const collapsed = element.querySelector<HTMLButtonElement>('aside button.rail-toggle');
    expect(collapsed?.getAttribute('aria-label')).toBe('Show sidebar');
    expect(collapsed?.getAttribute('aria-expanded')).toBe('false');
    expect(collapsed?.querySelector('pk-icon')?.getAttribute('name')).toBe('chevron-right');
    collapsed?.click();
    expect(toggles).toBe(2);
  });

  it('keeps every destination as a named icon in the collapsed rail and marks the current page', async () => {
    await show(true, 'settings');

    expect(element.querySelector('aside')?.classList.contains('collapsed')).toBe(true);
    for (const name of destinations) {
      const control = named(name);
      expect(control?.getAttribute('title')).toBe(name);
      expect(control?.textContent?.trim()).toBe('');
      expect(control?.querySelector('pk-icon')).not.toBeNull();
    }
    expect(named('Team settings')?.getAttribute('aria-current')).toBe('page');
    expect(named('Fleet')?.getAttribute('aria-current')).toBeNull();
    expect(named('Account security')?.getAttribute('href')).toBe('https://id.example.com/account');
    expect(element.querySelector('aside .rail-teams select')).toBeNull();
    expect(profile()?.querySelector('pk-language-switch')).toBeTruthy();
    expect(named('Workspace team')?.textContent?.trim()).toBe('S');
  });

  it('tells which destination was chosen from the collapsed rail', async () => {
    await show(true);
    const pages: string[] = [];
    const created = vi.fn();
    const signedOut = vi.fn();
    fixture.componentInstance.pageSelected.subscribe((page) => pages.push(page));
    fixture.componentInstance.createTeam.subscribe(created);
    fixture.componentInstance.signOut.subscribe(signedOut);

    for (const name of ['Sessions', 'Fleet', 'Workspace', 'Team settings', 'Account', 'Create team', 'Sign out'])
      named(name)?.click();

    expect(pages).toEqual(['activity', 'fleet', 'workspace', 'settings', 'account']);
    expect(created).toHaveBeenCalledTimes(1);
    expect(signedOut).toHaveBeenCalledTimes(1);
  });

  it('offers no account page to a paired device, which has no account', async () => {
    fixture.componentRef.setInput('paired', true);
    await show(false);

    expect(named('Account')).toBeUndefined();
    expect(element.querySelector('.rail-user-name')?.textContent).not.toContain('Ada Lovelace');
  });

  it('opens the team picker from the collapsed rail and closes after a team is chosen', async () => {
    await show(true);
    const teams: string[] = [];
    fixture.componentInstance.teamSelected.subscribe((team) => teams.push(team));
    expect(element.querySelector('dialog')).toBeNull();

    named('Workspace team')?.click();
    await fixture.whenStable();
    const dialog = element.querySelector('dialog');
    expect(dialog?.textContent).toContain('Workspace team');
    expect(dialog?.querySelector('pk-language-switch')).toBeNull();
    const picker = dialog?.querySelector<HTMLSelectElement>('select[aria-label="Workspace team"]');
    expect([...(picker?.options ?? [])].map((option) => option.textContent?.trim())).toEqual([
      'Select a team',
      'Studio',
      'Lab',
    ]);

    picker!.value = account.teams[1].id;
    picker!.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    expect(teams).toEqual([account.teams[1].id]);
    expect(element.querySelector('dialog')).toBeNull();
  });

  it('offers the language alone in the rail of a paired device without teams', async () => {
    fixture.componentRef.setInput('account', null);
    fixture.componentRef.setInput('page', 'workspace');
    fixture.componentRef.setInput('paired', true);
    fixture.componentRef.setInput('collapsed', true);
    await fixture.whenStable();

    expect(named('Workspace')?.getAttribute('aria-current')).toBe('page');
    expect(named('Fleet')).toBeUndefined();
    expect(profile()?.contains(named('Unpair device')!)).toBe(true);
    expect(profile()?.querySelector('pk-language-switch')).toBeTruthy();
    expect(named('Workspace team')).toBeUndefined();
  });
});
