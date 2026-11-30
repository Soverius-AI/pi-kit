import test from 'node:test';
import assert from 'node:assert/strict';
import { LoopbackGuard } from '../lib/sidecar/loopback-guard.js';

test('every way to listen on a port ends on the loopback interface', () => {
  const done = (): void => undefined;
  const loopback = (port: unknown, ...rest: unknown[]): unknown[] => [{ port, host: '127.0.0.1' }, ...rest];
  assert.deepEqual(LoopbackGuard.rewrite([8080]), loopback(8080));
  assert.deepEqual(LoopbackGuard.rewrite([8080, '0.0.0.0', done]), loopback(8080, done));
  assert.deepEqual(LoopbackGuard.rewrite([]), loopback(0));
  assert.deepEqual(LoopbackGuard.rewrite([done]), loopback(0, done));
  assert.deepEqual(LoopbackGuard.rewrite([undefined, done]), loopback(0, done));
  assert.deepEqual(LoopbackGuard.rewrite(['9000', done]), loopback(9000, done));
  assert.deepEqual(LoopbackGuard.rewrite([{ port: 7000, host: '::', ipv6Only: false }, done]), loopback(7000, done));
  assert.deepEqual(LoopbackGuard.rewrite([{ host: '0.0.0.0' }]), loopback(0));
  assert.deepEqual(LoopbackGuard.rewrite([{}, done]), loopback(0, done));
});

test('a pipe, a socket path and a handle are left as they are', () => {
  const handle = { fd: 3 };
  assert.deepEqual(LoopbackGuard.rewrite(['/tmp/relay.sock']), ['/tmp/relay.sock']);
  assert.deepEqual(LoopbackGuard.rewrite([{ path: '/tmp/relay.sock' }]), [{ path: '/tmp/relay.sock' }]);
  assert.deepEqual(LoopbackGuard.rewrite([handle]), [handle]);
});
