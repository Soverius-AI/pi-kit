import { DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { appSettingsSettings, provideMockApi } from '@pi-kit/api';
import {
  CLOUD_HOST_POLICY_SETTING,
  CloudHostSetupLink,
  type CloudHostLink,
  type CloudHostLinkSetup,
} from '@pi-kit/remote-protocol';
import { QrCamera } from '@pi-kit/remote-ui';
import { CloudLinkPanel } from './cloud-link';

describe('Settings › Remote access › pi-kit Cloud link', () => {
  const previous = window.piKit;
  const code = 'A'.repeat(43);
  const link: CloudHostLink = { origin: 'https://cloud.example.com', id: '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f' };
  const getCloudLink = vi.fn<() => Promise<CloudHostLink | null>>();
  const connectCloudLink = vi.fn<(setup: CloudHostLinkSetup) => Promise<void>>();
  const disconnectCloudLink = vi.fn<() => Promise<void>>();
  const savedSettings = vi.fn<() => Promise<Record<string, unknown>>>();

  beforeEach(() => {
    vi.resetAllMocks();
    getCloudLink.mockResolvedValue(null);
    connectCloudLink.mockResolvedValue(undefined);
    disconnectCloudLink.mockResolvedValue(undefined);
    savedSettings.mockResolvedValue({});
    TestBed.configureTestingModule({
      deferBlockBehavior: DeferBlockBehavior.Manual,
      providers: provideMockApi([[appSettingsSettings, savedSettings, () => []]]),
    });
    window.piKit = { getBackendUrl: async () => '', getCloudLink, connectCloudLink, disconnectCloudLink };
  });

  afterEach(() => {
    window.piKit = previous;
  });

  const render = async (inputs: { startConnect?: boolean } = {}) => {
    const fixture = TestBed.createComponent(CloudLinkPanel);
    if (inputs.startConnect !== undefined) fixture.componentRef.setInput('startConnect', inputs.startConnect);
    const settle = async () => {
      for (let i = 0; i < 2; i++) {
        fixture.detectChanges();
        await fixture.whenStable();
      }
      fixture.detectChanges();
    };
    await settle();
    const el = fixture.nativeElement as HTMLElement;
    const q = <T extends HTMLElement = HTMLElement>(id: string) =>
      el.querySelector<T>(`[data-testid="cloud-link-${id}"]`);
    const type = (id: string, value: string) => {
      const input = q<HTMLInputElement>(id)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    return { fixture, el, q, type, settle };
  };

  it('only shares local usage on request and restores the saved choice if a change fails', async () => {
    getCloudLink.mockResolvedValue(link);
    const cloudUsage = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('Save failed'))
      .mockResolvedValueOnce(true);
    Object.assign(window.piKit!, { cloudUsage });
    const { el, settle } = await render();
    const toggle = el.querySelector<HTMLInputElement>('input[aria-labelledby="cloud-usage-label"]')!;
    expect(cloudUsage.mock.calls).toEqual([[link.id]]);
    expect(toggle.checked).toBe(false);
    toggle.click();
    await settle();
    expect(cloudUsage).toHaveBeenLastCalledWith(link.id, true);
    expect(toggle.checked).toBe(false);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Save failed');
    toggle.click();
    await settle();
    expect(toggle.checked).toBe(true);
  });

  it('signs the linked desktop in and refreshes the directory without opening Fleet', async () => {
    getCloudLink.mockResolvedValue(link);
    const openCloudWorkspace = vi.fn();
    const signInCloud = vi.fn().mockResolvedValue(true);
    const cloudDirectory = vi
      .fn()
      .mockResolvedValueOnce({ ...link, directory: null })
      .mockResolvedValue({ ...link, directory: [] });
    Object.assign(window.piKit!, { openCloudWorkspace, signInCloud, cloudDirectory });
    const { q, settle } = await render();
    q('sign-in')!.click();
    await settle();
    expect(signInCloud).toHaveBeenCalledOnce();
    expect(openCloudWorkspace).not.toHaveBeenCalled();
    expect(q('sign-in')).toBeNull();
  });

  it('says it is not linked and offers Connect without calling the host', async () => {
    const { q } = await render();
    expect(getCloudLink).toHaveBeenCalledOnce();
    expect(q('status')?.textContent).toContain('Not linked');
    expect(q('connect')).not.toBeNull();
    expect(q('dialog')).toBeNull();
    expect(connectCloudLink).not.toHaveBeenCalled();
  });

  it('shows that the linked computer can keep working under its saved team policy', async () => {
    getCloudLink.mockResolvedValue(link);
    savedSettings.mockResolvedValue({
      [CLOUD_HOST_POLICY_SETTING]: {
        policy: { roomsDisabled: true, attendantDisabled: true },
        sync: 'cached',
        requiredSkills: ['engineering'],
      },
    });
    const { fixture, q } = await render();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(q('status')?.textContent).toContain('Saved team policy is active');
    });
  });

  it('defaults to pi-kit Cloud, validates both fields and sends only a normalized origin and code', async () => {
    const { q, type, settle } = await render();
    q('connect')!.click();
    await settle();
    expect(q<HTMLInputElement>('origin')?.value).toBe('https://cloud.pi-kit.dev');
    expect(q<HTMLInputElement>('code')?.type).toBe('password');
    type('origin', 'http://cloud.example.com');
    type('code', 'short');
    q('submit')!.click();
    await settle();
    expect(q('origin-error')).not.toBeNull();
    expect(q('code-error')).not.toBeNull();
    expect(connectCloudLink).not.toHaveBeenCalled();
    type('origin', 'https://Cloud.Example.com/');
    type('code', ` ${code} `);
    getCloudLink.mockResolvedValue(link);
    q('submit')!.click();
    await settle();
    expect(connectCloudLink).toHaveBeenCalledExactlyOnceWith({ origin: 'https://cloud.example.com', code });
    expect(q('dialog')).toBeNull();
    expect(q('status')?.textContent).toContain('Linked to cloud.example.com');
    expect(q('lifetime')?.textContent).toContain('only while pi-kit runs here');
  });

  it('names the default pi-kit Cloud as the destination of a bare setup code', async () => {
    const { q, type, settle } = await render();
    q('connect')!.click();
    await settle();
    type('code', code);
    expect(q('destination')?.textContent).toContain('cloud.pi-kit.dev');
    expect(q('destination')?.getAttribute('data-custom')).toBeNull();
    expect(q('source')).toBeNull();
    expect(connectCloudLink).not.toHaveBeenCalled();
  });

  it('accepts a full setup link pasted into the setup field, shows its custom Cloud and still waits for Connect', async () => {
    const setup = { origin: 'https://cloud.example.com:8443', code };
    const { q, type, settle } = await render();
    q('connect')!.click();
    await settle();
    type('code', `  ${CloudHostSetupLink.format(setup)}  `);
    expect(q<HTMLInputElement>('origin')?.value).toBe(setup.origin);
    expect(q<HTMLInputElement>('code')?.value).toBe(code);
    expect(q<HTMLInputElement>('code')?.type).toBe('password');
    expect(q('source')?.textContent).toContain('filled from the link');
    expect(q('destination')?.textContent).toContain('cloud.example.com:8443');
    expect(q('destination')?.getAttribute('data-custom')).toBe('true');
    expect(q('code-error')).toBeNull();
    expect(connectCloudLink).not.toHaveBeenCalled();
    // Editing the address by hand ends the "from the link" note; the typed address is what Connect uses.
    type('origin', 'https://other.example.com');
    expect(q('source')).toBeNull();
    expect(q('destination')?.textContent).toContain('other.example.com');
    type('origin', setup.origin);
    q('submit')!.click();
    await settle();
    expect(connectCloudLink).toHaveBeenCalledExactlyOnceWith(setup);
  });

  it.each([
    ['an http link', `http://cloud.example.com/setup/desktop#${'A'.repeat(43)}`],
    ['a link to another page', `https://cloud.example.com/invite#${'A'.repeat(43)}`],
    ['a link with a query', `https://cloud.example.com/setup/desktop?code=${'A'.repeat(43)}`],
    ['a link with a short code', 'https://cloud.example.com/setup/desktop#short'],
  ])('rejects %s in the setup field at once and never connects', async (_name, value) => {
    const { q, type, settle } = await render();
    q('connect')!.click();
    await settle();
    type('code', value);
    expect(q('code-error')?.textContent).toContain('full HTTPS setup link');
    expect(q<HTMLInputElement>('code')?.getAttribute('aria-invalid')).toBe('true');
    expect(q<HTMLInputElement>('origin')?.value).toBe('https://cloud.pi-kit.dev');
    q('submit')!.click();
    await settle();
    expect(connectCloudLink).not.toHaveBeenCalled();
    expect(q('dialog')).not.toBeNull();
  });

  it('opens the Connect dialog by itself only when asked and this computer is not linked', async () => {
    const asked = await render({ startConnect: true });
    expect(asked.q('dialog')).not.toBeNull();
    expect(asked.q<HTMLInputElement>('code')?.value).toBe('');
    expect(connectCloudLink).not.toHaveBeenCalled();
    asked.fixture.destroy();
    getCloudLink.mockResolvedValue(link);
    const linked = await render({ startConnect: true });
    expect(linked.q('dialog')).toBeNull();
    expect(linked.q('status')?.textContent).toContain('Linked to cloud.example.com');
    linked.fixture.destroy();
    getCloudLink.mockResolvedValue(null);
    const plain = await render();
    expect(plain.q('dialog')).toBeNull();
  });

  it('accepts a desktop setup QR and waits for local confirmation before calling Cloud', async () => {
    const { fixture, q, settle } = await render();
    q('connect')!.click();
    await settle();
    const scan = Array.from(q('dialog')!.querySelectorAll('button')).find(({ textContent }) =>
      textContent?.includes('Scan setup QR'),
    );
    scan!.click();
    await settle();
    const [camera] = await fixture.getDeferBlocks();
    await camera.render(DeferBlockState.Complete);
    const scanner: QrCamera = fixture.debugElement.query(By.directive(QrCamera)).componentInstance;
    const setup = { origin: link.origin, code };
    const value = CloudHostSetupLink.format(setup);
    expect(scanner.accepts()(value)).toBe(true);
    expect(scanner.accepts()(value.replace('https:', 'http:'))).toBe(false);
    expect(scanner.accepts()(value.replace('/setup/desktop', '/invite'))).toBe(false);
    expect(scanner.accepts()(value.replace('#', '?code='))).toBe(false);
    scanner.scanned.emit(value);
    await settle();
    expect(q<HTMLInputElement>('origin')?.value).toBe(link.origin);
    expect(q<HTMLInputElement>('code')?.value).toBe(code);
    expect(q('source')?.textContent).toContain('filled from the QR');
    expect(q('destination')?.textContent).toContain('cloud.example.com');
    expect(connectCloudLink).not.toHaveBeenCalled();
    q('submit')!.click();
    await settle();
    expect(connectCloudLink).toHaveBeenCalledExactlyOnceWith(setup);
  });

  it('keeps the dialog open with the host error and clears the code when it closes', async () => {
    connectCloudLink.mockRejectedValue(
      new Error(
        "Error invoking remote method 'pi-kit:cloud-link-connect': Error: Cloud could not accept this setup code.",
      ),
    );
    const { q, type, settle } = await render();
    q('connect')!.click();
    await settle();
    type('code', code);
    q('submit')!.click();
    await settle();
    expect(q('dialog-error')?.textContent?.trim()).toBe('Cloud could not accept this setup code.');
    expect(q('dialog')).not.toBeNull();
    q('dialog')!
      .querySelector<HTMLFormElement>('form')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(q('dialog')).toBeNull();
    q('connect')!.click();
    await settle();
    expect(q<HTMLInputElement>('code')?.value).toBe('');
    expect(q('dialog-error')).toBeNull();
  });

  it('asks before disconnecting and disconnects only on confirmation', async () => {
    getCloudLink.mockResolvedValue(link);
    const { q, settle } = await render();
    expect(q('status')?.textContent).toContain('Linked to cloud.example.com');
    q('disconnect')!.click();
    await settle();
    expect(q('disconnect-dialog')?.textContent).toContain('cloud.example.com');
    expect(disconnectCloudLink).not.toHaveBeenCalled();
    q('disconnect-confirm')!.click();
    await settle();
    expect(disconnectCloudLink).toHaveBeenCalledOnce();
    expect(q('disconnect-dialog')).toBeNull();
    expect(q('status')?.textContent).toContain('Not linked');
  });

  it('shows a failed status check with a retry', async () => {
    getCloudLink.mockRejectedValue(new Error('Host unavailable'));
    const { q, settle } = await render();
    expect(q('error')?.textContent).toContain('Host unavailable');
    expect(q('connect')).toBeNull();
    getCloudLink.mockResolvedValue(null);
    q('retry')!.click();
    await settle();
    expect(q('status')?.textContent).toContain('Not linked');
  });
});
