import { type ExecutionContext, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { DesktopBridge } from '../desktop/desktop-bridge';
import { CloudLink } from './cloud-link';
import { ConnectorKey } from './connector-key';
import { ConnectorKeyGuard } from './connector-key.guard';

class Caller {
  static readonly key = 'c'.repeat(43);

  static context(header: string | undefined): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => ({ get: () => header }) }),
    } as unknown as ExecutionContext;
  }

  static guard(key: string | undefined = Caller.key): ConnectorKeyGuard {
    return new ConnectorKeyGuard(
      new ConnectorKey({
        current: { host: key ? { origin: 'https://cloud.example.test', id: 'host', key } : undefined },
      }),
    );
  }
}

describe('ConnectorKeyGuard', () => {
  it('admits the connector of the linked host', () => {
    expect(Caller.guard().canActivate(Caller.context(Caller.key))).toBe(true);
  });

  it.each([undefined, '', 'another-key', Caller.key.slice(0, -1), `${Caller.key}0`])(
    'hides the route from a caller that sends %j',
    (header) => {
      expect(() => Caller.guard().canActivate(Caller.context(header))).toThrow(NotFoundException);
    },
  );

  it('follows the link: the key stops matching on unlink, and only the new key matches after a new link', () => {
    const host = { origin: 'https://cloud.example.test', id: crypto.randomUUID(), key: Caller.key };
    const link = new CloudLink({ managedHost: host }, new DesktopBridge());
    const guard = new ConnectorKeyGuard(new ConnectorKey(link));
    expect(guard.canActivate(Caller.context(Caller.key))).toBe(true);
    link.replace({});
    expect(() => guard.canActivate(Caller.context(Caller.key))).toThrow(NotFoundException);
    link.replace({ host: { ...host, id: 'another', key: 'another-connector-key-0123456789' } });
    expect(() => guard.canActivate(Caller.context(Caller.key))).toThrow(NotFoundException);
    expect(guard.canActivate(Caller.context('another-connector-key-0123456789'))).toBe(true);
  });

  it('hides the route on a host that is not linked to Cloud', () => {
    expect(() =>
      new ConnectorKeyGuard(new ConnectorKey({ current: {} })).canActivate(Caller.context(Caller.key)),
    ).toThrow(NotFoundException);
  });
});
