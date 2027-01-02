import { english } from '@pi-kit/i18n/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CONNECTOR_CATALOG, type McpCheckResult, type McpServer } from '@pi-kit/protocol';
import { ComposioStore, ConnectorsStore, SecretsStore } from '@pi-kit/settings/api';
import { mcpRows } from '@pi-kit/settings/util';
import { AddServerWizard } from './add-server-wizard';

describe('AddServerWizard', () => {
  const wizard = signal<{ id?: string } | undefined>({});
  const servers = signal<McpServer[]>([]);
  const store = {
    wizard,
    catalog: signal(CONNECTOR_CATALOG),
    servers,
    rows: () => mcpRows(english, CONNECTOR_CATALOG, servers()),
    busy: signal(new Set<string>()),
    notice: signal<{ level: 'info' | 'error'; text: string; trust?: boolean; server?: string } | undefined>(undefined),
    threadId: () => 't1' as string | undefined,
    choiceOf: () => ({ scope: 'user' as const }),
    loadCatalog: vi.fn(async () => undefined),
    check: vi.fn(async (): Promise<McpCheckResult> => ({
      ok: true,
      status: 'reachable',
      message: 'Answered in 12 ms · 3 tools: search, open, list.',
    })),
    add: vi.fn(async () => true),
    addServer: vi.fn(async () => true),
    setExposure: vi.fn(async () => true),
    closeWizard: vi.fn(() => wizard.set(undefined)),
    trustFolder: vi.fn(),
  };
  const secrets = {
    status: signal({ available: true, label: 'macOS Keychain' }),
    loadStatus: vi.fn(async () => undefined),
  };

  const open = (tile?: string, scope?: 'project') => {
    const f = TestBed.createComponent(AddServerWizard);
    f.detectChanges();
    if (scope) fill(f, 'gallery-scope', scope);
    if (tile) click(f, 'tile-' + tile);
    return f;
  };
  const root = (f: { nativeElement: unknown }): HTMLElement => f.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(f: { nativeElement: unknown }, selector: string): T | null =>
    root(f).querySelector<T>(selector);
  const fill = (f: ReturnType<typeof open>, id: string, value: string): void => {
    const field = q<HTMLInputElement | HTMLSelectElement>(f, `[data-testid=${id}]`)!;
    field.value = value;
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input'));
    f.detectChanges();
  };
  const click = (f: ReturnType<typeof open>, id: string): void => {
    q(f, `[data-testid=${id}]`)!.click();
    f.detectChanges();
  };
  const submit = async (f: ReturnType<typeof open>) => {
    click(f, 'server-add');
    await f.whenStable();
    f.detectChanges();
  };
  const upload = async (f: ReturnType<typeof open>, name: string, data: object) => {
    const input = q<HTMLInputElement>(f, '[data-testid=connector-client-file]')!;
    Object.defineProperty(input, 'files', { value: [new File([JSON.stringify(data)], name)] });
    input.dispatchEvent(new Event('change'));
    await new Promise((resolve) => setTimeout(resolve));
    await f.whenStable();
    f.detectChanges();
  };
  const commandServer = (name: string, args: string) => {
    const f = open('custom');
    fill(f, 'custom-name', name);
    fill(f, 'custom-kind', 'command');
    fill(f, 'custom-command', 'npx');
    fill(f, 'custom-args', args);
    return f;
  };

  const composio = { open: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    wizard.set({});
    servers.set([]);
    store.notice.set(undefined);
    store.busy.set(new Set());
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: ConnectorsStore, useValue: store },
        { provide: SecretsStore, useValue: secrets },
        { provide: ComposioStore, useValue: composio },
      ],
    });
  });

  it('starts with the catalog as a gallery, "Your own server" last, and a search and a scope select above it', () => {
    const f = open();
    const tiles = Array.from(root(f).querySelectorAll('.pk-choices.pk-gallery button')).map((b) =>
      b.getAttribute('data-testid'),
    );
    expect(tiles.slice(0, -2)).toEqual(CONNECTOR_CATALOG.connectors.map((c) => `tile-${c.id}`));
    expect(tiles.slice(-2)).toEqual(['tile-composio-apps', 'tile-custom']);
    expect(q(f, '[data-testid=gallery-search]')).not.toBeNull();
    expect(
      Array.from(q<HTMLSelectElement>(f, '[data-testid=gallery-scope]')?.options ?? []).map((o) =>
        o.textContent?.trim(),
      ),
    ).toEqual(['For me', 'This project only']);
    expect(root(f).querySelectorAll('.dots i.on')).toHaveLength(1);
    expect(q(f, '.foot .hint')?.textContent).toBe('Step 1 of 2, next: details');
    expect(q(f, '[data-testid=tile-composio-apps]')?.textContent).toContain('optional');
    q<HTMLButtonElement>(f, '[data-testid=tile-composio-apps]')?.click();
    expect(composio.open).toHaveBeenCalled();
  });

  it('the search narrows the gallery', () => {
    const f = open();
    fill(f, 'gallery-search', 'jira');
    expect(
      Array.from(root(f).querySelectorAll('.pk-gallery button')).map((b) => b.getAttribute('data-testid')),
    ).toEqual(['tile-atlassian']);
    fill(f, 'gallery-search', 'zzzz');
    expect(root(f).textContent).toContain('No service matches');
  });

  it('a service that is already added says so on its tile', () => {
    servers.set([
      {
        name: 'linear',
        scope: 'global',
        source: '/u/mcp.json',
        transport: 'http',
        target: 'https://mcp.linear.app/mcp',
        exposure: 'deferred',
        enabled: true,
        state: 'connected',
        oauth: true,
      },
    ]);
    const f = open();
    expect(q(f, '[data-testid=tile-linear] .chip.ok')?.textContent).toBe('added');
    expect(q(f, '[data-testid=tile-notion] .chip.ok')).toBeNull();
  });

  it('a catalog service goes to its details and is added without a check; an OAuth one asks for no input', async () => {
    const f = open('linear');
    expect(q(f, '[data-wstep=details]')).not.toBeNull();
    expect(q(f, '[data-testid=details-service]')?.textContent).toContain('Linear');
    expect(q(f, '[data-testid=connector-token]')).toBeNull();
    expect(q(f, '[data-testid=server-add]')?.textContent?.trim()).toBe('Add and sign in');
    expect(q(f, '[data-testid=check-server]')).toBeNull();
    await submit(f);
    expect(store.check).not.toHaveBeenCalled();
    expect(store.add).toHaveBeenCalledWith(expect.objectContaining({ id: 'linear', scope: 'user' }));
  });

  it('a token service asks for the token in a password field, says where it goes, and sends it once', async () => {
    const bearer = CONNECTOR_CATALOG.connectors.find((c) => c.auth.type === 'bearer')!;
    const f = open(bearer.id);
    const field = q<HTMLInputElement>(f, '[data-testid=connector-token]') as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(root(f).textContent).toContain('macOS Keychain');
    click(f, 'server-add');
    expect(q(f, '[data-testid=server-error]')?.textContent).toBe('Paste the token first.');
    expect(store.add).not.toHaveBeenCalled();
    field.value = 'ghp_secret_token_value';
    await submit(f);
    expect(store.add).toHaveBeenCalledWith(expect.objectContaining({ id: bearer.id, token: 'ghp_secret_token_value' }));
    // the field is emptied before the request leaves, and the token is on no part of the page
    expect(field.value).toBe('');
    expect(root(f).innerHTML).not.toContain('ghp_secret_token_value');
  });

  it('Google: shows the setup steps, starts on read only, fills the client from the downloaded JSON and checks the id', async () => {
    const f = open('gmail');
    const steps = q(f, '[data-testid=connector-setup-steps]');
    expect(steps?.querySelectorAll('li').length).toBeGreaterThanOrEqual(5);
    expect(steps?.textContent).toContain('Error 403: access_denied');
    expect(steps?.querySelector<HTMLAnchorElement>('a[href*="gmailmcp.googleapis.com"]')).not.toBeNull();
    expect(q<HTMLSelectElement>(f, '[data-testid=variant]')?.value).toBe('readonly');

    fill(f, 'connector-client-id', 'GOCSPX-not-an-id');
    click(f, 'server-add');
    expect(q(f, '[data-testid=server-error]')?.textContent).toContain('.apps.googleusercontent.com');
    expect(store.add).not.toHaveBeenCalled();

    await upload(f, 'client_secret.json', {
      web: { client_id: '1-a.apps.googleusercontent.com', client_secret: 'GOCSPX-s' },
    });
    expect(q<HTMLInputElement>(f, '[data-testid=connector-client-id]')?.value).toBe('1-a.apps.googleusercontent.com');
    expect(q<HTMLInputElement>(f, '[data-testid=connector-client-secret]')?.value).toBe('GOCSPX-s');
    await submit(f);
    expect(store.add).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'gmail',
        variant: 'readonly',
        clientId: '1-a.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-s',
      }),
    );
  });

  it('Google: a file without a client is refused with a clear message', async () => {
    const f = open('google-calendar');
    await upload(f, 'key.json', { type: 'service_account' });
    expect(q(f, '[data-testid=server-error]')?.textContent).toContain('not an OAuth client file');
  });

  it('Google: once Gmail has an app, Calendar offers to use it and sends only a reference to it', async () => {
    servers.set([
      {
        name: 'gmail',
        scope: 'global',
        source: '/u/mcp.json',
        transport: 'http',
        target: 'https://gmailmcp.googleapis.com/mcp/v1',
        exposure: 'codemode',
        enabled: true,
        state: 'connected',
        oauth: true,
        clientId: '1-a.apps.googleusercontent.com',
      },
    ]);
    const f = open('google-calendar');
    const reuse = q<HTMLInputElement>(f, '[data-testid=connector-shared-app] input') as HTMLInputElement;
    expect(q(f, '[data-testid=connector-shared-app]')?.textContent).toContain('Gmail');
    reuse.click();
    f.detectChanges();
    expect(q(f, '[data-testid=connector-client-id]')).toBeNull();
    expect(root(f).textContent).toContain('1-a.apps.googleusercontent.com');
    await submit(f);
    expect(store.add).toHaveBeenCalledWith({
      id: 'google-calendar',
      scope: 'user',
      exposure: CONNECTOR_CATALOG.connectors.find((c) => c.id === 'google-calendar')?.exposure,
      variant: 'readonly',
      clientFrom: 'gmail',
    });
  });

  it('a server of your own: refuses a bad name or address before anything is checked or written', async () => {
    const f = open('custom');
    click(f, 'server-add');
    expect(q(f, '[data-testid=server-error]')?.textContent).toMatch(/letters, digits/);
    fill(f, 'custom-name', 'docs-search');
    fill(f, 'custom-url', 'http://example.com/mcp');
    click(f, 'server-add');
    expect(q(f, '[data-testid=server-error]')?.textContent).toMatch(/https:\/\//);
    expect(store.check).not.toHaveBeenCalled();
    expect(store.add).not.toHaveBeenCalled();
  });

  it('a server of your own: checks that it answers, shows the answer, then adds it with the request the form describes', async () => {
    const f = open('custom');
    fill(f, 'custom-name', 'docs-search');
    fill(f, 'custom-url', 'https://docs.internal.example/mcp');
    fill(f, 'custom-description', 'Internal docs');
    click(f, 'headers-add');
    fill(f, 'headers-key-0', 'Authorization');
    fill(f, 'headers-value-0', 'Bearer tok-123-abcdefghijklmnop');
    const value = q<HTMLInputElement>(f, '[data-testid=headers-value-0]') as HTMLInputElement;
    expect(value.type).toBe('password');
    await submit(f);
    // the token went to the check once (for that call only) and to the request once, with the mark that sends it to the keychain
    expect(store.check).toHaveBeenCalledWith({
      url: 'https://docs.internal.example/mcp',
      token: 'tok-123-abcdefghijklmnop',
    });
    expect(q(f, '[data-testid=check-result]')?.textContent).toContain('reachable');
    expect(store.addServer).toHaveBeenCalledWith({
      name: 'docs-search',
      kind: 'url',
      url: 'https://docs.internal.example/mcp',
      headers: [{ key: 'Authorization', value: 'Bearer tok-123-abcdefghijklmnop', secret: true }],
      exposure: 'codemode',
      description: 'Internal docs',
      enabled: true,
      scope: 'user',
    });
    // the secret is on no part of the page, and "As it will be written" names the command that prints it
    expect(root(f).innerHTML).not.toContain('tok-123-abcdefghijklmnop');
    expect(q(f, '[data-testid=as-written-text]')?.textContent).toContain(
      '"Authorization": "!pi-kit-secret get mcp-docs-search-header-Authorization"',
    );
  });

  it('a server of your own as a command: arguments and environment rows, and a variable that is not a secret stays plain', async () => {
    const f = commandServer('files', '-y server-files "a b"');
    click(f, 'env-add');
    fill(f, 'env-key-0', 'ROOT');
    fill(f, 'env-value-0', '/srv/data');
    click(f, 'env-add');
    fill(f, 'env-key-1', 'API_KEY');
    fill(f, 'env-value-1', 'abc-123');
    expect((q(f, '[data-testid=env-value-0]') as HTMLInputElement).type).toBe('text');
    expect((q(f, '[data-testid=env-value-1]') as HTMLInputElement).type).toBe('password');
    await submit(f);
    expect(store.check).toHaveBeenCalledWith({ command: 'npx' });
    expect(store.addServer).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'files',
        kind: 'command',
        command: 'npx',
        args: ['-y', 'server-files', 'a b'],
        env: [
          { key: 'ROOT', value: '/srv/data' },
          { key: 'API_KEY', value: 'abc-123', secret: true },
        ],
      }),
    );
  });

  it('a check that fails stops the add once, and "Add anyway" goes ahead', async () => {
    store.check.mockResolvedValueOnce({
      ok: false,
      status: 'unreachable',
      message: 'Could not reach it: ECONNREFUSED.',
    });
    const f = commandServer('mine', '-y missing-mcp');
    await submit(f);
    expect(store.check).toHaveBeenCalledWith({ command: 'npx' });
    expect(store.addServer).not.toHaveBeenCalled();
    expect(q(f, '[data-testid=check-result]')?.getAttribute('data-status')).toBe('unreachable');
    expect(q(f, '[data-testid=server-add]')?.textContent?.trim()).toBe('Add anyway');
    await submit(f);
    expect(store.addServer).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'mine',
        kind: 'command',
        command: 'npx',
        args: ['-y', 'missing-mcp'],
        scope: 'user',
      }),
    );
  });

  it('"This project only" is chosen in the gallery and carried to the request', async () => {
    const f = open('linear', 'project');
    await submit(f);
    expect(store.add).toHaveBeenCalledWith(expect.objectContaining({ id: 'linear', scope: 'project' }));
  });

  it('Back returns to the gallery sliding the other way, and Escape closes', () => {
    const f = open('custom');
    click(f, 'wizard-back');
    expect(q(f, '[data-wstep=gallery]')?.classList.contains('back')).toBe(true);
    let closed = 0;
    f.componentInstance.closed.subscribe(() => closed++);
    q(f, '.win')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(closed).toBe(1);
    expect(store.closeWizard).toHaveBeenCalled();
  });

  it('opened for a service that needs a token it starts on the details', () => {
    wizard.set({ id: 'github' });
    const g = open();
    expect(q(g, '[data-wstep=details]')).not.toBeNull();
    expect(q(g, '[data-testid=connector-token]')).not.toBeNull();
    expect(q(g, 'h2')?.textContent).toBe('Add a server');
  });

  it('a project-only custom server carries its scope into the form and the request', async () => {
    const f = open('custom', 'project');
    expect((q(f, '[data-testid=details-scope]') as HTMLSelectElement).value).toBe('project');
    fill(f, 'custom-name', 'local-docs');
    fill(f, 'custom-url', 'http://localhost:8080/mcp');
    await submit(f);
    expect(store.addServer).toHaveBeenCalledWith(expect.objectContaining({ name: 'local-docs', scope: 'project' }));
  });
});
