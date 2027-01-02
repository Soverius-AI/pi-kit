import { stubDialogs } from '@pi-kit/testing';
import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CloudHttp } from '@pi-kit/remote-cloud-http';
import { CloudPlatform } from '@pi-kit/remote-platform';
import type { AccountDeletionPreview } from '@pi-kit/remote-protocol';
import { AccountDeletionIntent, RemoteAccessStore } from '@pi-kit/remote-access/data';
import { CloudCompactLayout } from '@pi-kit/remote-ui';
import { AccountSettings } from './account-settings';

@Component({
  imports: [AccountSettings],
  template: `<pk-account-settings [(confirming)]="confirming" />`,
})
class Host {
  readonly confirming = signal(false);
}

describe('Account deletion', () => {
  const cloud = 'https://cloud.example.com';
  const deletion = '/api/remote/cloud/account/deletion';
  const studio = '11111111-1111-4111-8111-111111111111';
  const lab = '22222222-2222-4222-8222-222222222222';
  const requests: { request: string; body: unknown }[] = [];
  const signIn = vi.fn((_url: string): Promise<string | undefined> => Promise.resolve(undefined));
  let preview: AccountDeletionPreview;
  let refusal: { status: number; code: string } | null;
  let fixture: ComponentFixture<Host>;
  let element: HTMLElement = document.createElement('div');

  const sent = (request: string): unknown[] =>
    requests.filter((made) => made.request === request).map(({ body }) => body);
  const dialog = (): HTMLDialogElement | null => element.querySelector('dialog');
  const button = (name: string, within: ParentNode = element): HTMLButtonElement | undefined =>
    [...within.querySelectorAll<HTMLButtonElement>('button')].find(
      (candidate) => candidate.textContent?.trim() === name,
    );
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 4; turn++) await fixture.whenStable();
  };
  const mount = async (session: Record<string, unknown> = {}): Promise<void> => {
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init: RequestInit = {}) => {
      const { pathname } = new URL(String(input), window.location.origin);
      const method = init.method ?? 'GET';
      requests.push({
        request: `${method} ${pathname}`,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (pathname === '/api/remote/auth/session')
        return Promise.resolve(
          Response.json({ signInEnabled: true, signInOrigin: cloud, expiresAt: Date.now() + 3_600_000, ...session }),
        );
      if (pathname !== deletion) return Promise.resolve(new Response(null, { status: 204 }));
      if (method === 'GET') return Promise.resolve(Response.json(preview));
      return Promise.resolve(
        refusal
          ? Response.json({ message: 'Refused.', code: refusal.code }, { status: refusal.status })
          : Response.json({ identity: preview.identity }),
      );
    });
    await TestBed.inject(RemoteAccessStore).restore();
    fixture = TestBed.createComponent(Host);
    element = fixture.nativeElement;
    document.body.append(element);
    await settle();
  };
  const open = async (): Promise<void> => {
    button('Delete account')?.click();
    await settle();
  };

  const confirm = async (email: string): Promise<void> => {
    await mount();
    await open();
    dialog()!.querySelector<HTMLInputElement>('input[name="account-email"]')!.value = email;
    button('Delete account', dialog()!)!.click();
    await settle();
  };

  beforeEach(() => {
    requests.length = 0;
    refusal = null;
    signIn.mockClear();
    sessionStorage.clear();
    preview = {
      email: 'alice@example.com',
      teams: [
        { id: studio, name: 'Studio', otherMembers: 2, computers: 1 },
        { id: lab, name: 'Lab', otherMembers: 0, computers: 0 },
      ],
      memberships: 3,
      identity: 'deleted',
      signIn: 'recent',
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: CloudPlatform, useValue: { native: false, name: 'web', signIn } },
        { provide: CloudCompactLayout, useValue: { compact: signal(false) } },
      ],
    });
    stubDialogs();
  });

  afterEach(() => {
    element.remove();
    TestBed.resetTestingModule();
    CloudHttp.setMobileSession();
    vi.unstubAllGlobals();
  });

  it('shows only the section for deleting the account where the Cloud names no addresses', async () => {
    await mount();

    expect(element.querySelector('a')).toBeNull();
    expect(button('Delete account')?.classList.contains('btn-outline')).toBe(true);
    expect(element.querySelector('pk-icon[name="trash"]')).toBeNull();
  });

  it('offers the privacy policy and account security the Cloud names', async () => {
    await mount({
      privacyUrl: 'https://example.com/privacy',
      accountSecurityUrl: 'https://id.example.com/security',
    });

    const links = [...element.querySelectorAll('a')].map((link) => [
      link.querySelector('strong')?.textContent,
      link.href,
    ]);
    expect(links).toEqual([
      ['Privacy policy', 'https://example.com/privacy'],
      ['Account security', 'https://id.example.com/security'],
    ]);
  });

  it('names the teams that go with the account, what is anonymised, and starts in the email field', async () => {
    await mount();
    await open();

    expect(fixture.componentInstance.confirming()).toBe(true);
    expect(dialog()?.querySelector('h2')?.textContent?.trim()).toBe('Delete account');
    expect(
      [...(dialog()?.querySelectorAll('li') ?? [])].map((item) => [
        item.querySelector('strong')?.textContent?.trim(),
        item.querySelector('small')?.textContent?.trim(),
      ]),
    ).toEqual([
      ['Studio', 'Other members: 2 · Computers: 1'],
      ['Lab', 'Other members: 0 · Computers: 0'],
    ]);
    expect(dialog()?.textContent).toContain('You also leave 3 other teams. They continue without you.');
    expect(dialog()?.textContent).toContain('You are the Owner of these teams. They are deleted with your account;');
    expect(dialog()?.textContent).toContain('Audit and usage records of your teams stay, but no longer name you.');
    expect(dialog()?.textContent).toContain('Your sign-in account is deleted too.');
    expect(dialog()?.textContent).toContain('Type alice@example.com to confirm');
    expect(document.activeElement).toBe(dialog()?.querySelector('input[name="account-email"]'));
    expect(button('Delete account', dialog() ?? element)?.classList.contains('btn-error')).toBe(true);
    expect(sent(`POST ${deletion}`)).toEqual([]);
  });

  it('lists no teams when none is deleted, and says where the sign-in account stays', async () => {
    preview = { ...preview, teams: [], memberships: 1, identity: 'kept' };
    await mount({ accountSecurityUrl: 'https://id.example.com/security' });
    await open();

    expect(dialog()?.querySelector('ul')).toBeNull();
    expect(dialog()?.textContent).toContain('You also leave 1 other team. It continues without you.');
    expect(dialog()?.textContent).toContain('Only your pi-kit Cloud data is deleted.');
    expect(dialog()?.querySelector('a')?.getAttribute('href')).toBe('https://id.example.com/security');
  });

  it.each([
    ['bob@example.com', null, [], 'Enter your email address exactly as shown.'],
    [
      'alice@example.com',
      { status: 400, code: 'identity.deletion-confirmation-invalid' },
      [{ email: 'alice@example.com', teams: [studio, lab] }],
      'The email address does not match your account.',
    ],
  ])('keeps the account and shows the confirmation error for %s', async (email, response, posts, message) => {
    refusal = response;
    await confirm(email);
    expect(sent(`POST ${deletion}`)).toEqual(posts);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent?.trim()).toBe(message);
    expect(TestBed.inject(RemoteAccessStore).connection()).not.toBeNull();
  });

  it('turns into a sign-in when the relay wants a recent one, and leaves for it remembering to come back', async () => {
    refusal = { status: 403, code: 'identity.recent-sign-in-required' };
    await confirm('alice@example.com');

    expect(dialog()?.querySelector('input[name="account-email"]')).toBeNull();
    expect(dialog()?.textContent).toContain('For your protection, sign in again before you delete your account.');
    const again = button('Sign in again', dialog() ?? element);
    expect(again?.classList.contains('btn-primary')).toBe(true);

    again?.click();
    await settle();

    expect(signIn).toHaveBeenCalledExactlyOnceWith(cloud + '/api/remote/auth/login?switch=1');
    expect(AccountDeletionIntent.take()).toBe(true);
    expect(AccountDeletionIntent.take()).toBe(false);
  });

  it('opens on the confirmation when the address asks for it, as after the sign-in', async () => {
    await mount();
    fixture.componentInstance.confirming.set(true);
    await settle();

    expect(dialog()?.textContent).toContain('Type alice@example.com to confirm');
  });

  it('asks the relay for no plan once nobody is signed in, as right after the deletion', async () => {
    await mount({ expiresAt: null });
    fixture.componentInstance.confirming.set(true);
    await settle();

    expect(sent(`GET ${deletion}`)).toEqual([]);
    expect(dialog()).toBeNull();
  });

  it('closes on Cancel without deleting and tells the page', async () => {
    await mount();
    await open();

    button('Cancel', dialog() ?? element)?.click();
    await settle();

    expect(dialog()).toBeNull();
    expect(fixture.componentInstance.confirming()).toBe(false);
    expect(sent(`POST ${deletion}`)).toEqual([]);
  });

  it('says in the section why the plan could not be read, and opens nothing', async () => {
    await mount();
    refusal = null;
    preview = { ...preview, email: 'not an address' };
    await open();

    expect(dialog()).toBeNull();
    expect(element.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
      'Could not check what deleting your account removes. Try again.',
    );
    expect(fixture.componentInstance.confirming()).toBe(false);
  });

  it('deletes the account with the typed email and signs the browser out', async () => {
    await confirm('alice@example.com');

    const access = TestBed.inject(RemoteAccessStore);
    expect(sent(`POST ${deletion}`)).toEqual([{ email: 'alice@example.com', teams: [studio, lab] }]);
    expect(access.connection()).toBeNull();
    expect(access.accountDeleted()).toBe('deleted');
    expect(dialog()).toBeNull();
    expect(sent(`GET ${deletion}`)).toHaveLength(1);
  });
});
