import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { RemoteAccessStore } from '@pi-kit/remote-access/api';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteCloud, RemoteTeamDetail } from '@pi-kit/remote-protocol';
import { CloudAccountStore, TeamStore } from '@pi-kit/remote-teams/data';
import { CloudNotices } from '@pi-kit/remote-ui';
import { TeamSettings } from './team-settings';
import { TeamRunnersSlot, TeamUsageSlot, TeamWorkspaceCredentialsSlot } from './team-settings-slots';

@Component({
  imports: [TeamSettings, TeamRunnersSlot, TeamUsageSlot, TeamWorkspaceCredentialsSlot],
  template: `
    @if (teams.team(); as team) {
      <pk-team-settings [team]="team" [cloud]="cloud" [(tab)]="tab" (teamDeleted)="deleted.set($event)">
        <ng-template pkTeamWorkspaceCredentials><p>Workspace credentials</p></ng-template>
        <ng-template pkTeamRunners let-active
          ><p data-slot="runners">{{ active }}</p></ng-template
        >
        <ng-template pkTeamUsage let-active
          ><p data-slot="usage">{{ active }}</p></ng-template
        >
      </pk-team-settings>
    }
  `,
})
class Host {
  readonly teams = TestBed.inject(TeamStore);
  readonly cloud = TeamSettingsFixture.cloud;
  readonly tab = signal('');
  readonly deleted = signal('');
}

class TeamSettingsFixture {
  static readonly team = '11111111-1111-4111-8111-111111111111';
  static readonly computer = '33333333-3333-4333-8333-333333333333';
  static readonly origin = 'https://cloud.test';
  static readonly cloud: RemoteCloud = {
    teams: [{ id: TeamSettingsFixture.team, name: 'Studio', role: 'owner' }],
    remotes: [],
    subject: 'alice',
    personal: false,
    canCreateTeam: true,
  };

  static detail(role: RemoteTeamDetail['role']): RemoteTeamDetail {
    return {
      id: TeamSettingsFixture.team,
      name: 'Studio',
      role,
      members:
        role === 'owner'
          ? [
              { subject: 'alice', role: 'owner' },
              { subject: 'bob', role: 'operator', name: 'Bob' },
            ]
          : [],
      remotes: [{ id: TeamSettingsFixture.computer, name: 'Mac Studio', connected: true }],
      requiredSkills: [],
      skillInstalls: [],
      providers: ['anthropic'],
      hostPolicy: { roomsDisabled: false, attendantDisabled: false },
    };
  }
}

describe('TeamSettings', () => {
  const { team, origin, detail } = TeamSettingsFixture;
  const base = `/api/remote/cloud/teams/${team}`;
  const requests: string[] = [];
  let refuse = false;
  let fixture: ComponentFixture<Host>;
  let element: HTMLElement;

  const sent = (request: string): number => requests.filter((made) => made === request).length;
  const open = async (role: RemoteTeamDetail['role'], tab = ''): Promise<void> => {
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init: RequestInit = {}) => {
      const { pathname } = new URL(String(input), origin);
      const method = init.method ?? 'GET';
      requests.push(`${method} ${pathname}`);
      if (method !== 'GET')
        return Promise.resolve(
          refuse
            ? Response.json({ message: 'The relay refused this change.' }, { status: 409 })
            : new Response(null, { status: 204 }),
        );
      if (pathname === '/api/remote/cloud') return Promise.resolve(Response.json(TeamSettingsFixture.cloud));
      if (pathname === base) return Promise.resolve(Response.json(detail(role)));
      if (pathname === base + '/session-archive')
        return Promise.resolve(
          Response.json({
            enabled: true,
            sessions: [
              {
                host: TeamSettingsFixture.computer,
                thread: 'thread-1',
                title: 'Release notes',
                hostName: 'Mac Studio',
                updatedAt: 12,
              },
            ],
          }),
        );
      if (pathname === base + '/invitations')
        return Promise.resolve(Response.json({ available: true, invitations: [] }));
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    TestBed.inject(RemoteAccessStore).activate({
      mode: 'browser',
      origin,
      session: { expiresAt: Date.now() + 3_600_000 },
    });
    await TestBed.inject(CloudAccountStore).settle();
    await TestBed.inject(TeamStore).open(team);
    fixture = TestBed.createComponent(Host);
    fixture.componentInstance.tab.set(tab);
    await fixture.whenStable();
    element = fixture.nativeElement;
  };
  const tab = (name: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (candidate) => candidate.textContent?.trim() === name,
    );
  const button = (name: string, within: ParentNode = element): HTMLButtonElement | undefined =>
    [...within.querySelectorAll<HTMLButtonElement>('button')].find(
      (candidate) => candidate.textContent?.trim() === name || candidate.getAttribute('aria-label') === name,
    );
  const notice = (): string => {
    const message = TestBed.inject(CloudNotices).message();
    return message && 'key' in message ? message.key : '';
  };
  const slot = (name: string): string | undefined =>
    element.querySelector(`[data-slot="${name}"]`)?.textContent?.trim();

  beforeEach(() => {
    requests.length = 0;
    refuse = false;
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

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  it.each(['operator', 'viewer'] as const)(
    'shows the session archive to a team %s who opens the settings without choosing a tab',
    async (role) => {
      await open(role);

      expect(tab('Computers')).toBeUndefined();
      expect(tab('Policy')?.getAttribute('aria-selected')).toBe('true');
      await vi.waitFor(() => expect(sent(`GET ${base}/session-archive`)).toBe(1));
      await vi.waitFor(() => expect(element.querySelector('pk-team-session-archive')).not.toBeNull());
      await vi.waitFor(() => expect(button('Download JSON')).toBeDefined());
      expect(button('Delete')).toBeUndefined();
      expect(button('Delete all')).toBeUndefined();
      expect(fixture.componentInstance.tab()).toBe('');
    },
  );

  it.each([
    ['Delete', '/' + TeamSettingsFixture.computer + '/thread-1'],
    ['Delete all', ''],
  ])('confirms %s before deleting saved history and refreshes the archive', async (label, path) => {
    await open('owner', 'policy');
    await vi.waitFor(() => expect(button(label)).toBeDefined());
    button(label)!.click();
    await fixture.whenStable();
    const dialog = () => element.querySelector('pk-team-session-archive dialog[open]')!;
    const request = 'DELETE ' + base + '/session-archive' + path;
    expect(sent(request)).toBe(0);
    button('Cancel', dialog())!.click();
    await fixture.whenStable();
    expect(sent(request)).toBe(0);
    button(label)!.click();
    await fixture.whenStable();
    button(label, dialog())!.click();
    await vi.waitFor(() => expect(sent(request)).toBe(1));
    await vi.waitFor(() => expect(sent('GET ' + base + '/session-archive')).toBe(2));
  });

  it('starts an owner on the computers and loads what a tab needs when it is shown', async () => {
    await open('owner');

    expect(tab('Computers')?.getAttribute('aria-selected')).toBe('true');
    expect(element.textContent).toContain('Mac Studio');
    expect(sent(`GET ${base}/invitations`)).toBe(0);
    expect(sent(`GET ${base}/session-archive`)).toBe(0);
    expect(slot('runners')).toBe('false');
    expect(slot('usage')).toBe('false');

    tab('Members')?.click();
    await fixture.whenStable();
    await vi.waitFor(() => expect(sent(`GET ${base}/invitations`)).toBe(1));
    expect(fixture.componentInstance.tab()).toBe('members');

    tab('Runners')?.click();
    await fixture.whenStable();
    expect(slot('runners')).toBe('true');
    expect(slot('usage')).toBe('false');
  });

  it('opens the tab of the address', async () => {
    await open('owner', 'usage');

    expect(tab('Usage')?.getAttribute('aria-selected')).toBe('true');
    expect(slot('usage')).toBe('true');
    expect(slot('runners')).toBe('false');
  });

  it('deletes a provider key only after the owner confirms it, and says so once', async () => {
    await open('owner', 'policy');

    const trigger = button('Delete the anthropic key');
    expect(trigger?.classList.contains('pk-remove-trigger')).toBe(true);
    expect(trigger?.textContent?.trim()).toBe('');
    trigger?.click();
    await fixture.whenStable();
    const dialog = element.querySelector('dialog');
    expect(dialog?.querySelector('h2')?.textContent?.trim()).toBe('Delete provider key');
    expect(dialog?.textContent).toContain('anthropic');
    expect(sent(`DELETE ${base}/keys/anthropic`)).toBe(0);

    button('Delete key', dialog ?? element)?.click();
    await vi.waitFor(() => expect(sent(`DELETE ${base}/keys/anthropic`)).toBe(1));
    await vi.waitFor(() => expect(TestBed.inject(TeamStore).busy()).toBe(false));
    await fixture.whenStable();
    expect(element.querySelector('dialog')).toBeNull();
    expect(notice()).toBe('cloud.teams.keys.deleted');
  });

  it('keeps the confirmation open with the reason when removing a member fails', async () => {
    await open('owner', 'members');

    button('Remove Bob')?.click();
    await fixture.whenStable();
    const dialog = element.querySelector('dialog');
    expect(dialog?.querySelector('h2')?.textContent?.trim()).toBe('Remove team member');
    expect(dialog?.textContent).toContain('Bob loses access');

    refuse = true;
    button('Remove member', dialog ?? element)?.click();
    await vi.waitFor(() => expect(sent(`DELETE ${base}/members/bob`)).toBe(1));
    await vi.waitFor(() => expect(TestBed.inject(TeamStore).busy()).toBe(false));
    await fixture.whenStable();
    expect(element.querySelector('dialog [role="alert"]')?.textContent?.trim()).toBe(
      'The team changed. Review its members and try again.',
    );
    expect(notice()).toBe('');

    refuse = false;
    button('Remove member', element.querySelector('dialog') ?? element)?.click();
    await vi.waitFor(() => expect(sent(`DELETE ${base}/members/bob`)).toBe(2));
    await vi.waitFor(() => expect(TestBed.inject(TeamStore).busy()).toBe(false));
    await fixture.whenStable();
    expect(element.querySelector('dialog')).toBeNull();
    expect(notice()).toBe('cloud.teams.members.removed');
  });

  it('deletes the team only when its name is typed, through the same confirmation', async () => {
    await open('owner', 'general');

    button('Delete team')?.click();
    await fixture.whenStable();
    const dialog = element.querySelector('dialog');
    const name = dialog?.querySelector<HTMLInputElement>('input[name="team-name"]');
    expect(dialog?.querySelector('form.cloud-confirm')).not.toBeNull();
    expect(button('Delete team', dialog ?? element)?.classList.contains('btn-error')).toBe(true);

    if (name) name.value = 'Studi';
    button('Delete team', dialog ?? element)?.click();
    await fixture.whenStable();
    expect(sent(`DELETE ${base}`)).toBe(0);
    expect(dialog?.querySelector('[role="alert"]')?.textContent?.trim()).toBe('Enter the team name exactly as shown.');

    if (name) name.value = 'Studio';
    button('Delete team', dialog ?? element)?.click();
    await vi.waitFor(() => expect(sent(`DELETE ${base}`)).toBe(1));
    await vi.waitFor(() => expect(fixture.componentInstance.deleted()).toBe('Studio'));
  });

  it('offers a viewer nothing that changes the team', async () => {
    await open('viewer', 'policy');

    expect(button('Edit computer settings')).toBeUndefined();
    expect(button('Add key')).toBeUndefined();
    expect(button('Delete the anthropic key')).toBeUndefined();
    expect(tab('Manage team')).toBeUndefined();
  });
});
