import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackendConfig } from '../app/config';
import type { DesktopBridge } from '../desktop/desktop-bridge';
import { CloudLink, type CloudLinkState } from './cloud-link';

class ServiceHost {
  static readonly link = {
    origin: 'https://cloud.example.test',
    id: '5987f389-cc70-4bbd-95b3-d7a7798fb180',
    key: 'a'.repeat(43),
    workspaceRoot: '/data/cloud-workspaces/5987f389-cc70-4bbd-95b3-d7a7798fb180',
  };
  static readonly linked: CloudLinkState = {
    host: { origin: ServiceHost.link.origin, id: ServiceHost.link.id, key: ServiceHost.link.key },
    workspace: { projects: [], gitOrigin: 'https://github.com' },
    workspaceRoot: ServiceHost.link.workspaceRoot,
  };
  static readonly environment: Pick<BackendConfig, 'managedHost' | 'cloudWorkspace' | 'workspaceRoot'> = {
    managedHost: {
      origin: 'https://docker.example.test',
      id: 'c0a8012e-0000-4000-8000-000000000001',
      key: 'd'.repeat(43),
    },
    cloudWorkspace: { projects: ['project'], gitOrigin: 'https://git.example.test' },
  };

  answer: unknown = undefined;
  subscribed = 0;
  readonly asked: string[] = [];
  private listener?: (event: Record<string, unknown>) => void;
  readonly bridge = {
    hostRequest: async (type: string) => {
      this.asked.push(type);
      return this.answer;
    },
    onHostEvent: (type: string, listener: (event: Record<string, unknown>) => void) => {
      if (type !== 'cloud-link-event') throw new Error(`Unexpected host event ${type}.`);
      this.listener = listener;
      this.subscribed++;
      return () => {
        this.listener = undefined;
        this.subscribed--;
      };
    },
  } as unknown as DesktopBridge;

  send(link: unknown): void {
    this.listener?.({ type: 'cloud-link-event', link });
  }

  holder(config: ConstructorParameters<typeof CloudLink>[0] = {}) {
    const link = new CloudLink(config, this.bridge);
    const changes: [CloudLinkState, CloudLinkState][] = [];
    link.onChange((next, previous) => changes.push([next, previous]));
    return { link, changes };
  }
}

describe('CloudLink', () => {
  afterEach(() => vi.restoreAllMocks());

  it('starts from the link the environment configures and keeps it without a service host', async () => {
    const host = new ServiceHost();
    const { link, changes } = host.holder({ ...ServiceHost.environment, runnerWorkspace: '/runner/project' });
    await link.onModuleInit();
    expect(link.current).toEqual({
      host: ServiceHost.environment.managedHost,
      workspace: ServiceHost.environment.cloudWorkspace,
      workspaceRoot: undefined,
    });
    expect(link.runnerWorkspace).toBe('/runner/project');
    expect(changes).toEqual([]);
  });

  it('is not linked when neither the environment nor a service host says so', () => {
    expect(new ServiceHost().holder().link.current).toEqual({});
  });

  it('learns at start the link the service host already keeps', async () => {
    const host = new ServiceHost();
    host.answer = ServiceHost.link;
    const { link, changes } = host.holder();
    await link.ready;
    expect(host.asked).toEqual(['cloud-link']);
    expect(link.current).toEqual(ServiceHost.linked);
    expect(changes).toEqual([[ServiceHost.linked, {}]]);
  });

  it('is not ready before the service host answered, so nothing starts on an unlinked view of a linked computer', async () => {
    const host = new ServiceHost();
    const answers: ((link: unknown) => void)[] = [];
    host.answer = new Promise((resolve) => answers.push(resolve));
    const { link } = host.holder();
    let ready = false;
    void link.onModuleInit().then(() => (ready = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(ready).toBe(false);
    expect(link.current).toEqual({});
    for (const answer of answers) answer(ServiceHost.link);
    await link.ready;
    expect(link.current).toEqual(ServiceHost.linked);
  });

  it('stops waiting after a short deadline and still takes the answer when it comes', async () => {
    vi.useFakeTimers();
    try {
      const host = new ServiceHost();
      const answers: ((link: unknown) => void)[] = [];
      host.answer = new Promise((resolve) => answers.push(resolve));
      const { link } = host.holder();
      await vi.advanceTimersByTimeAsync(CloudLink.answerDeadlineMs);
      await link.ready;
      expect(link.current).toEqual({});
      for (const answer of answers) answer(ServiceHost.link);
      await vi.waitFor(() => expect(link.current).toEqual(ServiceHost.linked));
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses an enrollment in the environment that is not a Cloud origin, a computer id and a connector key', () => {
    const { managedHost } = ServiceHost.environment;
    for (const invalid of [
      { ...managedHost, origin: 'http://docker.example.test' },
      { ...managedHost, id: 'host' },
      { ...managedHost, key: 'short' },
      {},
    ])
      expect(() => new ServiceHost().holder({ managedHost: invalid })).toThrow('Invalid pi-kit Cloud host enrollment.');
  });

  it('reads the Cloud origin and the Git origin of the environment as origins, GitHub when none is named', () => {
    const { managedHost } = ServiceHost.environment;
    const configured = (gitOrigin?: string) =>
      new ServiceHost().holder({
        managedHost: { ...managedHost, origin: 'https://docker.example.test/' },
        cloudWorkspace: { projects: [], gitOrigin },
      }).link.current;
    expect(configured().host?.origin).toBe('https://docker.example.test');
    expect(configured().workspace?.gitOrigin).toBe('https://github.com');
    expect(configured('https://git.example.test/').workspace?.gitOrigin).toBe('https://git.example.test');
    expect(configured('git.example.test').workspace?.gitOrigin).toBeUndefined();
  });

  it('follows the service host when the computer is linked and unlinked while it runs', () => {
    const host = new ServiceHost();
    const { link, changes } = host.holder();
    host.send(ServiceHost.link);
    expect(link.current).toEqual(ServiceHost.linked);
    host.send(null);
    expect(link.current).toEqual({});
    expect(changes).toEqual([
      [ServiceHost.linked, {}],
      [{}, ServiceHost.linked],
    ]);
  });

  it('tells its listeners once when the service host repeats the link', async () => {
    const host = new ServiceHost();
    host.answer = ServiceHost.link;
    const { link, changes } = host.holder();
    host.send(ServiceHost.link);
    await link.onModuleInit();
    host.send({ ...ServiceHost.link });
    expect(changes).toHaveLength(1);
  });

  it('unlinks before it links to another computer or another Cloud', () => {
    for (const other of [
      { ...ServiceHost.link, id: 'c0a8012e-0000-4000-8000-000000000002' },
      { ...ServiceHost.link, origin: 'https://other.example.test' },
    ]) {
      const host = new ServiceHost();
      const { link, changes } = host.holder();
      host.send(ServiceHost.link);
      host.send(other);
      expect(changes.map(([next]) => next.host?.id)).toEqual([ServiceHost.link.id, undefined, other.id]);
      expect(link.current.host).toMatchObject({ origin: other.origin, id: other.id });
    }
  });

  it('returns to the environment’s link when the service host has none', () => {
    const host = new ServiceHost();
    const { link } = host.holder(ServiceHost.environment);
    host.send(ServiceHost.link);
    expect(link.current).toEqual({ ...ServiceHost.linked, workspace: ServiceHost.environment.cloudWorkspace });
    host.send(null);
    expect(link.current.host).toEqual(ServiceHost.environment.managedHost);
  });

  it('keeps the link it has when the service host sends something else', () => {
    const host = new ServiceHost();
    const { link, changes } = host.holder();
    const warned = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    host.send(ServiceHost.link);
    for (const invalid of [
      'linked',
      { ...ServiceHost.link, key: 'short' },
      { ...ServiceHost.link, id: 'host' },
      { ...ServiceHost.link, origin: 'http://cloud.example.test' },
      { ...ServiceHost.link, workspaceRoot: '' },
    ])
      host.send(invalid);
    expect(warned).toHaveBeenCalledTimes(5);
    expect(link.current).toEqual(ServiceHost.linked);
    expect(changes).toHaveLength(1);
  });

  it('stops listening to the service host when the backend shuts down', () => {
    const host = new ServiceHost();
    const { link, changes } = host.holder();
    expect(host.subscribed).toBe(1);
    link.onModuleDestroy();
    expect(host.subscribed).toBe(0);
    link.replace(ServiceHost.linked);
    expect(changes).toEqual([]);
  });
});
