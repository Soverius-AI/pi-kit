import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MemorySecretStore,
  NoSecretStore,
  selectSecretStore,
  writeSecurityPreferences,
  type SecretStore,
} from '@pi-kit/secret-store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testDirectory } from '../testing';
import { BG_DB_FILE, DB_FILE } from '../db/database.service';
import { startupSecretStore } from './security-config';

// Selection tests must never instantiate a native keychain, even on a macOS developer machine.
vi.mock('@pi-kit/secret-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pi-kit/secret-store')>();
  return { ...actual, selectSecretStore: vi.fn() };
});

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
let dir: string;
let native: SecretStore;
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  dir = testDirectory('pk-security-config-');
  native = {
    kind: 'keychain',
    label: 'Mock original macOS store',
    protected: true,
    available: vi.fn(() => true),
    get: vi.fn(() => undefined),
    set: vi.fn(),
    delete: vi.fn(() => false),
    list: vi.fn(() => []),
    accessStatus: vi.fn(() => ({ state: 'ready' as const })),
  };
  vi.mocked(selectSecretStore).mockImplementation((env = {}) => {
    const choice = env['PI_KIT_SECRET_STORE'];
    if (choice === 'macos' || choice === 'legacy') return native;
    if (choice === 'memory' || choice?.startsWith('file:')) return new MemorySecretStore();
    return new NoSecretStore();
  });
});
afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform);
  vi.clearAllMocks();
});

function expectNoNativeAccess(): void {
  for (const method of [native.available, native.get, native.set, native.delete, native.list, native.accessStatus]) {
    expect(method).not.toHaveBeenCalled();
  }
}

describe('startup security choices', () => {
  it('defaults a fresh macOS profile to none without probing native credentials', () => {
    const store = startupSecretStore(dir, {});
    expect(store.kind).toBe('none');
    expect(selectSecretStore).toHaveBeenCalledWith({});
    expectNoNativeAccess();
  });

  it('persisted credential opt-in selects macOS storage', () => {
    writeSecurityPreferences(dir, { credentialStoreEnabled: true });
    const store = startupSecretStore(dir, {});
    expect(store).toBe(native);
    expect(selectSecretStore).toHaveBeenCalledWith({ PI_KIT_SECRET_STORE: 'macos' });
    expectNoNativeAccess();
  });

  it.each(['none', 'legacy'])('respects explicit %s overrides instead of choosing macOS storage', (choice) => {
    startupSecretStore(dir, { PI_KIT_SECRET_STORE: choice });
    expect(selectSecretStore).toHaveBeenCalledWith({ PI_KIT_SECRET_STORE: choice });
    expectNoNativeAccess();
  });

  it.each([true, false])('uses credentialStoreEnabled=%s despite the opposite legacy database flag', (enabled) => {
    const preferences = { credentialStoreEnabled: enabled, databaseEncryptionEnabled: !enabled };
    writeFileSync(join(dir, 'security.json'), JSON.stringify(preferences));
    const store = startupSecretStore(dir, {});
    if (enabled) expect(store).toBe(native);
    else expect(store.kind).toBe('none');
    expectNoNativeAccess();
  });

  it.each([DB_FILE, BG_DB_FILE])('ignores encrypted %s when credentials are disabled', (file) => {
    writeFileSync(join(dir, file), Buffer.alloc(4096, 42));
    writeSecurityPreferences(dir, { credentialStoreEnabled: false });
    expect(startupSecretStore(dir, {}).kind).toBe('none');
    expectNoNativeAccess();
  });

  it.each([DB_FILE, BG_DB_FILE])('ignores encrypted %s without credential preferences', (file) => {
    writeFileSync(join(dir, file), Buffer.alloc(4096, 42));
    expect(startupSecretStore(dir, {}).kind).toBe('none');
    expectNoNativeAccess();
  });

  it('selects unattended macOS credentials only when opted in', () => {
    writeSecurityPreferences(dir, { credentialStoreEnabled: true, unattendedKeys: true });
    startupSecretStore(dir, {});
    expect(selectSecretStore).toHaveBeenCalledWith({ PI_KIT_SECRET_STORE: 'macos-unattended' });
    expectNoNativeAccess();
  });
});
