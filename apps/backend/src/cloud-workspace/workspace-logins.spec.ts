import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CloudLink } from '../cloud-host/cloud-link';
import { DesktopBridge } from '../desktop/desktop-bridge';
import type { LoginRun, PiConfigService } from '../pi/pi-config.service';
import { WorkspaceLogins } from './workspace-logins';

class SignIns {
  static readonly scope = 'a'.repeat(64);
  static readonly id = '6f1c2a4e-8b7d-4c3a-9e5f-0a1b2c3d4e5f';

  readonly run = {
    id: SignIns.id,
    provider: 'openai',
    done: false,
    events: Array.from({ length: 25 }, (_, index) => ({ type: 'progress', message: `step ${index}` })),
    answered: [] as string[][],
    cancelled: 0,
    answer(promptId: string, value: string) {
      this.answered.push([promptId, value]);
      return promptId === 'prompt-1';
    },
    cancel() {
      this.cancelled++;
    },
  };
  readonly signedOut: string[] = [];
  readonly link = new CloudLink(
    { managedHost: { origin: 'https://cloud.example.test', id: SignIns.id, key: 'k'.repeat(43) } },
    new DesktopBridge(),
  );
  readonly actions = new WorkspaceLogins(
    {
      startLogin: async () => this.run as unknown as LoginRun,
      logout: async (provider: string) => {
        this.signedOut.push(provider);
      },
    } as unknown as PiConfigService,
    this.link,
  );

  start() {
    return this.actions.execute(SignIns.scope, { action: 'signIn', login: { provider: 'openai', type: 'api_key' } });
  }
}

describe('WorkspaceLogins', () => {
  it('starts one sign-in per provider and pages its events', async () => {
    const signIns = new SignIns();
    await expect(signIns.start()).resolves.toEqual({ kind: 'login', id: SignIns.id });
    await expect(signIns.start()).rejects.toBeInstanceOf(ConflictException);
    const page = await signIns.actions.execute(SignIns.scope, { action: 'loginEvents', id: SignIns.id, cursor: 10 });
    expect(page).toMatchObject({ kind: 'loginEvents', cursor: 25 });
    expect(page.kind === 'loginEvents' && page.events).toHaveLength(15);
  });

  it('keeps a sign-in to the member and computer that started it', async () => {
    const signIns = new SignIns();
    await signIns.start();
    await expect(
      signIns.actions.execute('b'.repeat(64), { action: 'loginEvents', id: SignIns.id, cursor: 0 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers, cancels and signs out', async () => {
    const signIns = new SignIns();
    await signIns.start();
    const answer = (promptId: string) =>
      signIns.actions.execute(SignIns.scope, { action: 'answer', id: SignIns.id, answer: { promptId, value: 'key' } });
    await expect(answer('prompt-1')).resolves.toEqual({ kind: 'ok' });
    await expect(answer('prompt-2')).rejects.toThrow('The provider is no longer waiting for that answer.');
    await expect(signIns.actions.execute(SignIns.scope, { action: 'cancelLogin', id: SignIns.id })).resolves.toEqual({
      kind: 'ok',
    });
    expect(signIns.run.cancelled).toBe(1);
    await expect(signIns.actions.execute(SignIns.scope, { action: 'cancelLogin', id: SignIns.id })).rejects.toThrow(
      'The provider sign-in expired.',
    );
    await expect(signIns.actions.execute(SignIns.scope, { action: 'signOut', provider: 'openai' })).resolves.toEqual({
      kind: 'ok',
    });
    expect(signIns.signedOut).toEqual(['openai']);
  });

  it('cancels the pending sign-ins when the computer is unlinked from Cloud', async () => {
    const signIns = new SignIns();
    await signIns.start();
    signIns.link.replace({});
    expect(signIns.run.cancelled).toBe(1);
    await expect(
      signIns.actions.execute(SignIns.scope, { action: 'loginEvents', id: SignIns.id, cursor: 0 }),
    ).rejects.toThrow('The provider sign-in expired.');
    await expect(signIns.start()).resolves.toEqual({ kind: 'login', id: SignIns.id });
  });
});
