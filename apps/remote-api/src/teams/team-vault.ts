import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';

const KeyId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/);
const KeyMaterial = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const Keyring = z
  .object({
    active: KeyId,
    keys: z.record(KeyId, KeyMaterial),
    legacy: KeyId.optional(),
  })
  .strict();

const VERSION = 'v1';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export class TeamVault {
  private constructor(
    private readonly active: string,
    private readonly keys: ReadonlyMap<string, Buffer>,
    private readonly legacy?: Buffer,
  ) {}

  static configure(keyring: string | undefined, previous: string | undefined): TeamVault | undefined {
    const legacy = previous && KeyMaterial.safeParse(previous);
    if (legacy && !legacy.success) throw new Error('The previous team encryption key must encode 32 bytes.');
    const previousKey = legacy ? Buffer.from(legacy.data, 'base64url') : undefined;
    if (!keyring) {
      return previousKey ? new TeamVault('legacy', new Map([['legacy', previousKey]]), previousKey) : undefined;
    }
    let input: unknown;
    try {
      input = JSON.parse(keyring);
    } catch {
      throw new Error('The team keyring must be valid JSON.');
    }
    const result = Keyring.safeParse(input);
    if (!result.success) throw new Error('Invalid team keyring.');
    const { active, keys: raw, legacy: legacyId } = result.data;
    const keys = new Map(Object.entries(raw).map(([id, value]) => [id, Buffer.from(value, 'base64url')]));
    const retained = keys.get('legacy');
    if (previousKey && retained && !retained.equals(previousKey))
      throw new Error('The legacy key in the team keyring conflicts with the previous encryption key.');
    if (previousKey && !retained) keys.set('legacy', previousKey);
    const legacyKey = legacyId ? keys.get(legacyId) : previousKey;
    if (!keys.has(active) || keys.size > 16 || (legacyId && !legacyKey))
      throw new Error('The team keyring must name valid active and legacy keys.');
    if (previousKey && legacyId && !legacyKey?.equals(previousKey))
      throw new Error('The configured legacy key must match the previous encryption key.');
    return new TeamVault(active, keys, legacyKey);
  }

  seal(teamId: string, provider: string, value: string): string {
    const key = this.keys.get(this.active);
    if (!key) throw new Error('The active encryption key is unavailable.');
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(this.context(teamId, provider, this.active));
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${VERSION}.${this.active}.${Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url')}`;
  }

  open(teamId: string, provider: string, sealed: string): string {
    const parts = sealed.split('.');
    const wrapped = parts.length === 3 && parts[0] === VERSION;
    const id = wrapped ? parts[1] : undefined;
    const key = id ? this.keys.get(id) : this.legacy;
    const encoded = wrapped ? parts[2] : sealed;
    if (!key || !/^[A-Za-z0-9_-]+$/.test(encoded))
      throw new Error('The encryption key for this credential is unavailable.');
    const data = Buffer.from(encoded, 'base64url');
    if (data.length <= NONCE_BYTES + TAG_BYTES) throw new Error('Invalid encrypted provider credential.');
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, NONCE_BYTES));
    decipher.setAAD(this.context(teamId, provider, id));
    decipher.setAuthTag(data.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(data.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  }

  rewrap(teamId: string, provider: string, sealed: string): string {
    const value = this.open(teamId, provider, sealed);
    return sealed.startsWith(`${VERSION}.${this.active}.`) ? sealed : this.seal(teamId, provider, value);
  }

  private context(teamId: string, provider: string, id?: string): Buffer {
    return Buffer.from(id ? `${teamId}\0${provider}\0${VERSION}\0${id}` : `${teamId}\0${provider}`);
  }
}
