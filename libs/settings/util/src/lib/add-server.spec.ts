import { english } from '@pi-kit/i18n/testing';
import { CONNECTOR_CATALOG } from '@pi-kit/protocol';
import { describe, expect, it } from 'vitest';
import * as w from './add-server';

const catalog = CONNECTOR_CATALOG;
describe('the Add a server wizard', () => {
  it('falls back to custom input for unknown services and respects initial project scope', () => {
    const state = w.chooseServer(w.startAddServer('project'), 'nope', catalog);
    expect(state).toMatchObject({
      scope: 'project',
      choice: 'custom',
      draft: { name: '', kind: 'url', exposure: 'codemode' },
    });
  });

  it('matches names case-insensitively and searches the custom server option', () => {
    expect(w.filterCatalog(catalog, 'LINEAR').map((c) => c.id)).toContain('linear');
    expect(w.showsCustom('')).toBe(true);
    expect(w.showsCustom('command')).toBe(true);
    expect(w.showsCustom('zzzz')).toBe(false);
  });

  it('splits a command line the way pi takes it', () => {
    expect(w.splitCommand('npx -y @modelcontextprotocol/server-filesystem .')).toEqual([
      'npx',
      '-y',
      '@modelcontextprotocol/server-filesystem',
      '.',
    ]);
    expect(w.splitCommand('node "/Users/me/My Tools/server.js" \'two words\'')).toEqual([
      'node',
      '/Users/me/My Tools/server.js',
      'two words',
    ]);
    expect(w.splitCommand('  uvx   tools-mcp  ')).toEqual(['uvx', 'tools-mcp']);
    expect(w.splitCommand('')).toEqual([]);
  });

  it('checks the details of a server of your own before anything is written', () => {
    let s = w.chooseServer(w.startAddServer(), 'custom', catalog);
    expect(w.validateServer(english, s, catalog)?.field).toBe('name');
    s = w.patchDraft(s, { name: 'bad name' });
    expect(w.validateServer(english, s, catalog)?.message).toMatch(/letters, digits/);
    s = w.patchDraft(s, { name: 'docs-search', url: 'http://example.com/mcp' });
    expect(w.validateServer(english, s, catalog)?.field).toBe('url');
    s = w.patchDraft(s, { url: 'http://localhost:3000/mcp' });
    expect(w.validateServer(english, s, catalog)).toBeUndefined();
    s = w.patchDraft(s, { url: 'https://docs.internal.example/mcp' });
    expect(w.validateServer(english, s, catalog)).toBeUndefined();
    s = w.patchDraft(s, { kind: 'command', command: '  ' });
    expect(w.validateServer(english, s, catalog)?.field).toBe('command');
    s = w.patchDraft(s, { command: 'npx -y some-mcp-server' });
    expect(w.validateServer(english, s, catalog)).toBeUndefined();
  });

  it('asks a catalog service only for what its sign-in needs', () => {
    const bearer = catalog.connectors.find((c) => c.auth.type === 'bearer')!.id;
    const own = catalog.connectors.find((c) => c.auth.type === 'oauth-client')!.id;
    const token = w.chooseServer(w.startAddServer(), bearer, catalog);
    expect(w.validateServer(english, token, catalog)?.field).toBe('token');
    expect(w.validateServer(english, token, catalog, { token: true })).toBeUndefined();
    const client = w.chooseServer(w.startAddServer(), own, catalog);
    expect(w.validateServer(english, client, catalog, {})?.field).toBe('clientId');
    expect(w.validateServer(english, w.patchDraft(client, { clientId: 'abc' }), catalog)).toBeUndefined();
    expect(w.validateServer(english, w.chooseServer(w.startAddServer(), 'linear', catalog), catalog)).toBeUndefined();
  });

  it('builds the request for a server of your own, with the token only when one was typed', () => {
    let s = w.patchDraft(w.chooseServer(w.startAddServer(), 'custom', catalog), {
      name: 'docs-search',
      url: 'https://docs.internal.example/mcp',
      description: ' Internal docs ',
      exposure: 'deferred',
    });
    expect(w.connectRequest(s, catalog)).toEqual({
      id: 'custom',
      scope: 'user',
      exposure: 'deferred',
      custom: { name: 'docs-search', url: 'https://docs.internal.example/mcp', description: 'Internal docs' },
    });
    expect(w.connectRequest(s, catalog, { token: 'abc' })).toMatchObject({ token: 'abc', scope: 'user' });
    s = w.patchDraft({ ...s, scope: 'project' }, {});
    expect(w.connectRequest(s, catalog)?.scope).toBe('project');
    // a credential never goes into the project file
    expect(w.connectRequest(s, catalog, { token: 'abc' })?.scope).toBe('user');
    s = w.patchDraft(s, { kind: 'command', command: 'node "/a b/server.js" --x' });
    expect(w.connectRequest(s, catalog)?.custom).toEqual({
      name: 'docs-search',
      command: 'node',
      args: ['/a b/server.js', '--x'],
      description: 'Internal docs',
    });
    expect(w.connectRequest(s, catalog, { token: 'abc' })).not.toHaveProperty('token');
  });

  it('builds the request for a catalog service', () => {
    const s = w.chooseServer({ ...w.startAddServer(), scope: 'project' }, 'linear', catalog);
    expect(w.connectRequest(s, catalog)).toMatchObject({ id: 'linear', scope: 'project' });
    const bearer = catalog.connectors.find((c) => c.auth.type === 'bearer')!.id;
    const b = w.chooseServer({ ...w.startAddServer(), scope: 'project' }, bearer, catalog);
    expect(w.connectRequest(b, catalog, { token: 't' })).toMatchObject({ id: bearer, scope: 'user', token: 't' });
    expect(w.connectRequest(w.startAddServer(), catalog)).toBeUndefined();
  });

  it('offers "This project only" where a project file can hold the server', () => {
    const bearer = catalog.connectors.find((c) => c.auth.type === 'bearer')!.id;
    expect(w.projectAllowed('linear', catalog, true)).toBe(true);
    expect(w.projectAllowed('linear', catalog, false)).toBe(false);
    expect(w.projectAllowed(bearer, catalog, true)).toBe(false);
    expect(w.projectAllowed('custom', catalog, true)).toBe(true);
  });

  it('advances to custom details and returns to the gallery with the right action', () => {
    const gallery = w.startAddServer();
    expect(gallery).toMatchObject({ step: 'gallery', direction: 'forward', scope: 'user', query: '' });
    expect(w.primaryText(english, gallery, catalog)).toBe('Continue');
    const details = w.chooseServer(gallery, 'custom', catalog);
    expect(details).toMatchObject({ step: 'details', direction: 'forward' });
    expect(w.primaryText(english, details, catalog)).toBe('Add and connect');
    expect(w.backToGallery(details)).toMatchObject({ step: 'gallery', direction: 'back' });
  });

  it('opens a Google card on read-only access and catches a value that is not a Google client id', () => {
    const s = w.chooseServer(w.startAddServer(), 'gmail', catalog);
    expect(s.draft.variant).toBe('readonly');
    expect(w.chooseServer(w.startAddServer(), 'linear', catalog).draft.variant).toBe('');
    const typed = (clientId: string) => w.validateServer(english, w.patchDraft(s, { clientId }), catalog);
    expect(typed('GOCSPX-secret')).toMatchObject({ field: 'clientId' });
    expect(typed('GOCSPX-secret')?.message).toContain('.apps.googleusercontent.com');
    expect(typed('123-abc.apps.googleusercontent.com')).toBeUndefined();
    expect(w.validateServer(english, w.patchDraft(s, { clientFrom: 'google-calendar' }), catalog)).toBeUndefined();
  });

  it('reads the client id and secret from the JSON file Google’s console downloads', () => {
    const file = (body: unknown) => JSON.stringify(body);
    expect(
      w.oauthClientFile(file({ web: { client_id: ' a.apps.googleusercontent.com ', client_secret: 's' } })),
    ).toEqual({
      clientId: 'a.apps.googleusercontent.com',
      clientSecret: 's',
    });
    expect(w.oauthClientFile(file({ installed: { client_id: 'b.apps.googleusercontent.com' } }))).toEqual({
      clientId: 'b.apps.googleusercontent.com',
    });
    expect(w.oauthClientFile(file({ type: 'service_account', client_id: '1' }))).toBeUndefined();
    expect(w.oauthClientFile('not json')).toBeUndefined();
  });

  it('offers the app of the other Google card once it is set up, and sends a reference to it instead of a client', () => {
    const server = (name: string, target: string, clientId?: string) =>
      ({
        name,
        scope: 'global',
        source: 'u',
        transport: 'http',
        target,
        exposure: 'codemode',
        enabled: true,
        state: 'connected',
        oauth: true,
        ...(clientId ? { clientId } : {}),
      }) as const;
    const calendar = catalog.connectors.find((c) => c.id === 'google-calendar');
    const gmail = server('gmail', 'https://gmailmcp.googleapis.com/mcp/v1', 'c.apps.googleusercontent.com');
    expect(w.sharedAppSource(calendar, catalog, [gmail])).toMatchObject({ connector: { id: 'gmail' }, server: gmail });
    expect(w.sharedAppSource(calendar, catalog, [{ ...gmail, clientId: undefined }])).toBeUndefined();
    expect(
      w.sharedAppSource(calendar, catalog, [
        server('google-calendar', 'https://calendarmcp.googleapis.com/mcp/v1', 'x'),
      ]),
    ).toBeUndefined();
    expect(
      w.sharedAppSource(
        catalog.connectors.find((c) => c.id === 'slack'),
        catalog,
        [gmail],
      ),
    ).toBeUndefined();

    const s = w.patchDraft(w.chooseServer(w.startAddServer(), 'google-calendar', catalog), {
      clientFrom: 'gmail',
      clientId: 'ignored',
    });
    expect(w.connectRequest(s, catalog, { clientSecret: 'ignored too' })).toEqual({
      id: 'google-calendar',
      scope: 'user',
      exposure: calendar?.exposure,
      variant: 'readonly',
      clientFrom: 'gmail',
    });
  });
});
