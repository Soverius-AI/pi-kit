import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { WorkspaceSettingsInput, WorkspaceSettingsResult } from '@pi-kit/remote-protocol';
import { CloudLink } from '../cloud-host/cloud-link';
import { PiConfigService, type LoginRun } from '../pi/pi-config.service';

type LoginInput = Extract<
  WorkspaceSettingsInput,
  { action: 'signIn' | 'loginEvents' | 'answer' | 'cancelLogin' | 'signOut' }
>;

@Injectable()
export class WorkspaceLogins {
  static readonly lifetimeMs = 10 * 60_000;
  private readonly logins = new Map<string, { scope: string; run: LoginRun }>();

  constructor(
    private readonly pi: PiConfigService,
    link: CloudLink,
  ) {
    link.onChange((next) => {
      if (!next.host) this.cancelAll();
    });
  }

  async execute(scope: string, input: LoginInput): Promise<WorkspaceSettingsResult> {
    switch (input.action) {
      case 'signIn': {
        const { provider, type } = input.login;
        if (
          this.logins.size >= 8 ||
          [...this.logins.values()].some(({ run }) => run.provider === provider && !run.done)
        )
          throw new ConflictException('Finish the existing sign-in before starting another.');
        const run = await this.pi.startLogin(provider, type);
        this.logins.set(run.id, { scope, run });
        setTimeout(() => {
          if (!run.done) run.cancel();
          this.logins.delete(run.id);
        }, WorkspaceLogins.lifetimeMs).unref();
        return { kind: 'login', id: run.id };
      }
      case 'loginEvents': {
        const run = this.login(scope, input.id);
        const events = run.events.slice(input.cursor, input.cursor + 20);
        return { kind: 'loginEvents', cursor: input.cursor + events.length, events };
      }
      case 'answer': {
        const run = this.login(scope, input.id);
        if (!run.answer(input.answer.promptId, input.answer.value))
          throw new ConflictException('The provider is no longer waiting for that answer.');
        return { kind: 'ok' };
      }
      case 'cancelLogin': {
        const run = this.login(scope, input.id);
        if (!run.done) run.cancel();
        this.logins.delete(input.id);
        return { kind: 'ok' };
      }
      case 'signOut':
        await this.pi.logout(input.provider);
        return { kind: 'ok' };
    }
  }

  private cancelAll(): void {
    for (const { run } of this.logins.values()) if (!run.done) run.cancel();
    this.logins.clear();
  }

  private login(scope: string, id: string): LoginRun {
    const login = this.logins.get(id);
    if (login?.scope !== scope) throw new NotFoundException('The provider sign-in expired.');
    return login.run;
  }
}
