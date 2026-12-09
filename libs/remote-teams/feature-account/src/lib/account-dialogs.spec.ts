import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import { CloudAccountStore, TeamInvitationStore, TeamStore } from '@pi-kit/remote-teams/data';
import { CloudNotices } from '@pi-kit/remote-ui';
import { ComputerRemovalDialog } from './computer-removal-dialog';
import { CreateTeamDialog } from './create-team-dialog';
import { JoinTeamDialog } from './join-team-dialog';

@Component({ template: '' })
class Blank {}

describe('account dialogs', () => {
  const team = '11111111-1111-4111-8111-111111111111';
  const created = '11111111-1111-4111-8111-999999999999';
  const host = '22222222-2222-4222-8222-222222222222';
  const token = 'i'.repeat(43);
  const origin = 'https://cloud.example.com';
  const account = {
    subject: 'user-1',
    personal: false,
    canCreateTeam: true,
    teams: [{ id: team, name: 'Acme', role: 'owner' }],
    remotes: [{ id: host, name: 'Build server', connected: true, teamId: team, running: 0, waiting: [] }],
  };
  let refuse = false;
  let teams = account.teams;
  const requests: string[] = [];

  const mount = async <T>(component: new () => T) => {
    const fixture = TestBed.createComponent(component);
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    return { fixture, element, component: fixture.componentInstance };
  };
  const submit = async (element: HTMLElement, field: string, value: string) => {
    const input = element.querySelector<HTMLInputElement>(`input[name="${field}"]`)!;
    input.value = value;
    element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(TestBed.inject(CloudAccountStore).creating()).toBe(false));
  };

  beforeEach(async () => {
    refuse = false;
    teams = account.teams;
    requests.length = 0;
    sessionStorage.clear();
    vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
      const path = url.replace(/^.*\/api\/remote/, '');
      const method = options.method ?? 'GET';
      requests.push(method + ' ' + path);
      if (method !== 'GET' && refuse) return Response.json({ message: 'Refused.' }, { status: 403 });
      if (method === 'POST' && path === '/cloud/teams') {
        teams = [...teams, { id: created, name: 'New', role: 'owner' }];
        return Response.json(teams.at(-1));
      }
      if (method === 'DELETE') return new Response(null, { status: 204 });
      return Response.json({ ...account, teams });
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '**', component: Blank }]),
        { provide: CloudPlatform, useClass: WebCloudPlatform },
      ],
    });
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement): void {
        this.setAttribute('open', '');
      },
      close(this: HTMLDialogElement): void {
        this.removeAttribute('open');
      },
    });
    TestBed.inject(RemoteAccessStore).activate({
      mode: 'browser',
      origin,
      session: { expiresAt: Date.now() + 3_600_000 },
    });
    await TestBed.inject(CloudAccountStore).settle();
    await TestBed.inject(Router).navigateByUrl('/fleet');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('creates a team, closes and opens the new team', async () => {
    const { element, component } = await mount(CreateTeamDialog);
    const closed = vi.fn();
    component.closed.subscribe(closed);
    await submit(element, 'name', 'New');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/teams/' + created));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(
      TestBed.inject(CloudAccountStore)
        .account()
        ?.teams.map(({ id }) => id),
    ).toContain(created);
  });

  it('stays open and says why when the team could not be created', async () => {
    refuse = true;
    const { fixture, element, component } = await mount(CreateTeamDialog);
    const closed = vi.fn();
    component.closed.subscribe(closed);
    await submit(element, 'name', 'New');
    await fixture.whenStable();
    expect(closed).not.toHaveBeenCalled();
    expect(TestBed.inject(Router).url).toBe('/fleet');
    expect(element.textContent).toContain('You do not have permission for this change.');
  });

  it('removes a computer after the confirmation and says so in the shell notice', async () => {
    const teams = TestBed.inject(TeamStore);
    teams.requestRemoval({ teamId: team, id: host, name: 'Build server' });
    const { element } = await mount(ComputerRemovalDialog);
    const confirm = [...element.querySelectorAll<HTMLButtonElement>('button')].at(-1)!;
    confirm.click();
    await vi.waitFor(() => expect(teams.removal()).toBeNull());
    expect(requests).toContain(`DELETE /cloud/teams/${team}/remotes/${host}`);
    expect(TestBed.inject(CloudNotices).message()).toEqual({
      key: 'cloud.teams.computers.removed',
      params: { name: 'Build server' },
    });
    expect(TestBed.inject(CloudAccountStore).account()?.remotes).toEqual([]);
  });

  it('keeps the removal open with the reason when the relay refuses it', async () => {
    refuse = true;
    const teams = TestBed.inject(TeamStore);
    teams.requestRemoval({ teamId: team, id: host, name: 'Build server' });
    const { fixture, element } = await mount(ComputerRemovalDialog);
    [...element.querySelectorAll<HTMLButtonElement>('button')].at(-1)!.click();
    await vi.waitFor(() => expect(teams.removing()).toBe(false));
    await fixture.whenStable();
    expect(teams.removal()).not.toBeNull();
    expect(TestBed.inject(CloudNotices).message()).toBeNull();
    expect(element.textContent).toContain('You do not have permission for this change.');
  });

  it('reviews a pasted invitation of this Cloud and refuses one of another', async () => {
    const { fixture, element, component } = await mount(JoinTeamDialog);
    const closed = vi.fn();
    component.closed.subscribe(closed);
    const form = element.querySelector('form')!;
    const input = element.querySelector<HTMLInputElement>('input[name="invitation"]')!;
    input.value = 'https://elsewhere.example.com/#invite=' + token;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    expect(closed).not.toHaveBeenCalled();
    expect(TestBed.inject(TeamInvitationStore).token()).toBeNull();
    input.value = origin + '/#invite=' + token;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/invitation'));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(TeamInvitationStore).token()).toBe(token);
  });
});
