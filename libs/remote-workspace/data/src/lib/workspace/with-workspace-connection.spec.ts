import { REMOTE_CHAT_MAX_BYTES } from '@pi-kit/remote-protocol';
import { WorkspaceBackend } from './workspace-backend.testing';
import { WorkspacePolicy } from './workspace-state';

describe('withWorkspaceConnection', () => {
  const { access, host, online } = WorkspaceBackend;
  const reconnecting = { key: 'cloud.workspace.problems.reconnecting' };
  const unreadable = { key: 'cloud.workspace.problems.unreadable' };
  let backend: WorkspaceBackend;

  beforeEach(() => {
    backend = new WorkspaceBackend();
  });

  afterEach(() => backend.dispose());

  it('shows the overview the host streams', async () => {
    const stream = await backend.follow();
    expect(backend.store.host()).toBe(host);
    expect(backend.store.overview()).toEqual(online);
    expect(backend.store.error()).toBeNull();

    stream.send({ state: 'offline' });
    await WorkspaceBackend.settle();
    expect(backend.store.overview()).toEqual({ state: 'offline' });
    expect(backend.requests).toEqual([`GET ${host}/overview`]);
  });

  it('uses the browser session, or the mobile token when there is one', async () => {
    await backend.follow();
    backend.store.followHost({ ...access, session: { ...access.session, token: 'secret' } }, host, backend.expired);
    await WorkspaceBackend.settle();

    expect(backend.inits[0]).toMatchObject({ credentials: 'same-origin', headers: {}, redirect: 'error' });
    expect(backend.inits[1]).toMatchObject({ credentials: 'omit', headers: { Authorization: 'Bearer secret' } });
  });

  it('keeps one stream while the same host is followed with the same access', async () => {
    await backend.follow();
    backend.store.followHost(access, host, backend.expired);
    await WorkspaceBackend.settle();
    expect(backend.requests).toHaveLength(1);
    expect(backend.store.overview()).toEqual(online);

    await backend.follow({ state: 'offline' }, 'host-2');
    expect(backend.requests).toEqual([`GET ${host}/overview`, 'GET host-2/overview']);
    expect(backend.store.host()).toBe('host-2');
    expect(backend.store.overview()).toEqual({ state: 'offline' });
  });

  it('reports reconnecting after a dropped stream and recovers', async () => {
    const first = await backend.follow();
    const second = backend.overviewStream();

    first.drop();
    await WorkspaceBackend.settle();
    expect(backend.store.overview()).toBeNull();
    expect(backend.store.error()).toEqual(reconnecting);
    expect(backend.requests).toHaveLength(1);

    await WorkspaceBackend.advance(WorkspacePolicy.reconnectDelayMs - 1);
    expect(backend.requests).toHaveLength(1);
    await WorkspaceBackend.advance(1);
    expect(backend.requests).toHaveLength(2);

    second.send(online);
    await WorkspaceBackend.settle();
    expect(backend.store.overview()).toEqual(online);
    expect(backend.store.error()).toBeNull();
  });

  it('retries a host that cannot be reached or whose stream ends', async () => {
    backend.overviewStatus(503);
    const second = backend.overviewStream();
    backend.store.followHost(access, host, backend.expired);
    await WorkspaceBackend.settle();
    expect(backend.store.error()).toEqual(reconnecting);

    await WorkspaceBackend.advance(WorkspacePolicy.reconnectDelayMs);
    second.send(online);
    second.end();
    await WorkspaceBackend.settle();
    expect(backend.store.error()).toEqual(reconnecting);

    await WorkspaceBackend.advance(WorkspacePolicy.reconnectDelayMs);
    expect(backend.requests).toHaveLength(3);
    expect(backend.expired).not.toHaveBeenCalled();
  });

  it('hands an expired session to its caller and stops', async () => {
    backend.overviewStatus(401);
    backend.store.followHost(access, host, backend.expired);
    await WorkspaceBackend.settle();
    expect(backend.expired).toHaveBeenCalledTimes(1);

    await WorkspaceBackend.advance(10 * WorkspacePolicy.reconnectDelayMs);
    expect(backend.requests).toHaveLength(1);
    expect(backend.store.error()).toBeNull();
  });

  it.each([403, 404])('shows changed access on %i and stops', async (status) => {
    await backend.follow();
    await backend.open('thread-1');
    backend.overviewStatus(status);
    backend.store.followHost({ ...access }, host, backend.expired);
    await WorkspaceBackend.settle();

    expect(backend.store.overview()).toBeNull();
    expect(backend.store.error()).toEqual({ key: 'cloud.workspace.problems.accessChanged' });
    const requests = backend.requests.length;
    await WorkspaceBackend.advance(10 * WorkspacePolicy.reconnectDelayMs);
    expect(backend.requests).toHaveLength(requests);
    expect(backend.expired).not.toHaveBeenCalled();
  });

  it.each([
    ['a frame of another shape', `${JSON.stringify({ state: 'unknown' })}\n`],
    ['a frame that is not JSON', 'overview\n'],
    ['an oversized frame', 'x'.repeat(REMOTE_CHAT_MAX_BYTES + 1)],
  ])('shows an unreadable stream on %s and stops', async (_name, frame) => {
    const stream = await backend.follow();
    await backend.open('thread-1');
    const requests = backend.requests.length;

    stream.write(frame);
    await WorkspaceBackend.settle();
    expect(backend.store.overview()).toBeNull();
    expect(backend.store.error()).toEqual(unreadable);
    expect(backend.store.thread()).toBe('');

    await WorkspaceBackend.advance(10 * WorkspacePolicy.reconnectDelayMs);
    expect(backend.requests).toHaveLength(requests);
  });

  it('follows again when asked after a stop', async () => {
    const stream = await backend.follow();
    stream.write('overview\n');
    await WorkspaceBackend.settle();
    expect(backend.store.error()).toEqual(unreadable);

    await backend.follow();
    expect(backend.store.overview()).toEqual(online);
    expect(backend.store.error()).toBeNull();
  });

  it('leaves the host on disconnect and ignores what its stream still sends', async () => {
    const stream = await backend.follow();
    backend.store.disconnect();
    stream.send({ state: 'offline' });
    await WorkspaceBackend.advance(10 * WorkspacePolicy.reconnectDelayMs);

    expect(backend.store.host()).toBe('');
    expect(backend.store.overview()).toBeNull();
    expect(backend.store.error()).toBeNull();
    expect(backend.requests).toHaveLength(1);
  });

  it('follows nothing without a host', async () => {
    await backend.follow();
    backend.store.followHost(access, '', backend.expired);
    await WorkspaceBackend.settle();

    expect(backend.store.host()).toBe('');
    expect(backend.store.overview()).toBeNull();
    expect(backend.requests).toHaveLength(1);
  });
});
