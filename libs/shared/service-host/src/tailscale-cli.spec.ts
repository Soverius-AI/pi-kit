import { describe, expect, it } from 'vitest';
import { TailscaleCli } from './tailscale-cli';

describe('phone CLI environment', () => {
  it('overrides a disabled CLI flag on a copy while preserving the inherited shell level', () => {
    const parent = Object.freeze({ HOME: '/example/home', SHLVL: '2', TAILSCALE_BE_CLI: '0' });
    const result = TailscaleCli.environment(parent);
    expect(result).toEqual({ ...parent, TAILSCALE_BE_CLI: '1' });
    expect(result).not.toBe(parent);
    result.HOME = '/different/home';
    expect(parent.HOME).toBe('/example/home');
  });

  it('defaults to a copy of the current process environment', () => {
    const before = { ...process.env };
    const result = TailscaleCli.environment();
    expect(result).toEqual({ ...before, TAILSCALE_BE_CLI: '1' });
    expect(result).not.toBe(process.env);
    expect(process.env).toEqual(before);
  });
});
