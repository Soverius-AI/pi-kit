import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { CloudPlatform } from '@pi-kit/remote-platform';
import type { RemoteTeamDetail } from '@pi-kit/remote-protocol';
import { TeamUsage } from './team-usage';
import { UsageFileHandover } from './usage-file-handover';

@Component({
  imports: [TeamUsage],
  template: `<pk-team-usage [team]="team()" />`,
})
class Host {
  readonly team = signal(UsageFixture.detail());
}

class UsageFixture {
  static readonly team = '11111111-1111-4111-8111-111111111111';
  static readonly otherTeam = '22222222-2222-4222-8222-222222222222';
  static readonly origin = 'https://cloud.test';
  static readonly token = 'mobile_' + 't'.repeat(43);

  static detail(patch: Partial<RemoteTeamDetail> = {}): RemoteTeamDetail {
    return {
      id: UsageFixture.team,
      name: 'Studio',
      role: 'owner',
      members: [{ subject: 'alice', role: 'owner' }],
      remotes: [],
      requiredSkills: [],
      skillInstalls: [],
      providers: [],
      hostPolicy: { roomsDisabled: false, attendantDisabled: false },
      ...patch,
    };
  }
}

describe('TeamUsage', () => {
  type Call = { team: string; path: string; authorization: string | null };

  const { team, otherTeam, origin, token, detail } = UsageFixture;
  const calls: Call[] = [];
  const give = vi.fn(async (_file: File) => undefined);
  let exportStatus: number;
  let fixture: ComponentFixture<Host>;
  let element: HTMLElement;

  const sent = (id: string, path: string): Call[] => calls.filter((call) => call.team === id && call.path === path);
  const exportControl = (): HTMLElement | undefined =>
    [...element.querySelectorAll<HTMLElement>('a, button')].find(
      (control) => control.textContent?.trim() === 'Export team CSV',
    );
  const mount = async (native: boolean, shown: RemoteTeamDetail = detail()): Promise<void> => {
    TestBed.configureTestingModule({
      providers: [
        { provide: CloudPlatform, useValue: { native, name: native ? 'ios' : 'web' } },
        { provide: UsageFileHandover, useValue: { give } },
      ],
    });
    if (native) CloudHttp.setMobileSession({ origin, token });
    fixture = TestBed.createComponent(Host);
    fixture.componentInstance.team.set(shown);
    await fixture.whenStable();
    element = fixture.nativeElement;
    await vi.waitFor(() => expect(sent(shown.id, '/usage')).toHaveLength(1));
    await fixture.whenStable();
  };

  beforeEach(() => {
    sessionStorage.clear();
    calls.length = 0;
    give.mockClear();
    exportStatus = 200;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init: RequestInit = {}) => {
      const { pathname } = new URL(String(input), origin);
      const [, id = '', path = ''] = /^\/api\/remote\/cloud\/teams\/([^/]+)(\/.*)$/.exec(pathname) ?? [];
      calls.push({ team: id, path, authorization: new Headers(init.headers).get('Authorization') });
      if (path === '/usage/email') return Promise.resolve(Response.json({ available: false }));
      if (path === '/usage/export.csv')
        return Promise.resolve(new Response(exportStatus === 200 ? 'day,cost\n' : null, { status: exportStatus }));
      return Promise.resolve(new Response(null, { status: 503 }));
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    CloudHttp.setMobileSession();
    vi.unstubAllGlobals();
  });

  it('restores a relative period on reload and ignores invalid stored values', async () => {
    sessionStorage.setItem('pi-kit.cloud.usage.period', 'invalid');
    await mount(false);
    const period = (days: number) => element.querySelector<HTMLButtonElement>('[aria-label="Last ' + days + ' days"]')!;
    expect(period(30).getAttribute('aria-checked')).toBe('true');
    period(7).click();
    await fixture.whenStable();
    fixture.destroy();
    calls.length = 0;
    TestBed.resetTestingModule();
    await mount(false);
    expect(period(7).getAttribute('aria-checked')).toBe('true');
    period(30).click();
    expect(sessionStorage.getItem('pi-kit.cloud.usage.period')).toBeNull();
  });

  it('keeps the report it shows when the team is read again, and reads the report of another team', async () => {
    await mount(false);
    expect(sent(team, '/usage/email')).toHaveLength(1);

    fixture.componentInstance.team.set(detail({ name: 'Studio' }));
    await fixture.whenStable();

    expect(sent(team, '/usage')).toHaveLength(1);
    expect(sent(team, '/usage/email')).toHaveLength(1);

    fixture.componentInstance.team.set(detail({ id: otherTeam, name: 'Lab' }));
    await vi.waitFor(() => expect(sent(otherTeam, '/usage')).toHaveLength(1));
  });

  it('links the owner in the browser to the export of the team', async () => {
    await mount(false);

    const link = exportControl();

    expect(link?.tagName).toBe('A');
    expect(link?.getAttribute('href')).toContain(`/api/remote/cloud/teams/${team}/usage/export.csv?`);
    expect(link?.hasAttribute('download')).toBe(true);
  });

  it('downloads the export in the app with the session of the app and hands the file over', async () => {
    await mount(true);
    const control = exportControl();
    expect(control?.tagName).toBe('BUTTON');

    control?.click();
    await vi.waitFor(() => expect(give).toHaveBeenCalledTimes(1));

    expect(sent(team, '/usage/export.csv')).toEqual([
      { team, path: '/usage/export.csv', authorization: 'Bearer ' + token },
    ]);
    expect(give.mock.calls[0][0].name).toMatch(/^team-usage-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(element.querySelector('a[download]')).toBeNull();
  });

  it('says so when the export cannot be downloaded in the app', async () => {
    exportStatus = 503;
    await mount(true);

    exportControl()?.click();
    await vi.waitFor(() => expect(element.textContent).toContain('Cloud could not export the usage data.'));

    expect(give).not.toHaveBeenCalled();
  });

  it.each([false, true])('offers no export to a member who is no owner (app: %s)', async (native) => {
    await mount(native, detail({ role: 'operator' }));

    expect(exportControl()).toBeUndefined();
  });
});
