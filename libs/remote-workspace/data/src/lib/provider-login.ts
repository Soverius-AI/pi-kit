import { signal } from '@angular/core';
import type { LoginEvent } from '@pi-kit/protocol';
import { CloudProblem } from '@pi-kit/remote-cloud-http';
import { WorkspaceConfigurationApi, type WorkspaceSettingsSend } from './workspace-configuration';
import { WorkspacePolicy } from './workspace/workspace-state';
import { WorkspaceTask } from './workspace-task';

type Prompt = Extract<LoginEvent, { type: 'prompt' }>;

export class ProviderLogin {
  static readonly pollMs = 750;
  static readonly followMs = 10 * 60_000;
  static readonly toleratedFailures = 3;
  readonly result = signal<'done' | 'error' | null>(null);
  readonly authUrl = signal<string | null>(null);
  readonly instructions = signal('');
  readonly device = signal<{ url: string; code: string } | null>(null);
  readonly prompt = signal<Prompt | null>(null);
  readonly progress = signal('');
  private readonly task = new WorkspaceTask();
  readonly problem = this.task.problem;
  readonly busy = this.task.busy;
  private id = '';
  private cursor = 0;
  private ended = false;

  constructor(private readonly send: WorkspaceSettingsSend) {}

  static on(host: () => string): ProviderLogin {
    return new ProviderLogin(WorkspaceConfigurationApi.channel(host));
  }

  async start(provider: string, type: 'oauth' | 'api_key'): Promise<void> {
    await this.task.run(async (signal) => {
      const result = await this.send({ action: 'signIn', login: { provider, type } }, signal);
      if (result.kind !== 'login') throw new CloudProblem({ key: 'cloud.workspace.configuration.login.notStarted' });
      this.id = result.id;
      void this.follow(result.id);
    });
    if (this.problem() && !this.id) this.result.set('error');
  }

  async answer(promptId: string, value: string): Promise<void> {
    const id = this.id;
    await this.task.run(async (signal) => {
      await this.send({ action: 'answer', id, answer: { promptId, value } }, signal);
    });
  }

  cancel(): void {
    const id = this.id;
    this.id = '';
    this.task.stop();
    if (id && !this.ended) void this.send({ action: 'cancelLogin', id }).catch(() => undefined);
  }

  private async follow(id: string): Promise<void> {
    const end = Date.now() + ProviderLogin.followMs;
    const { signal } = this.task;
    let failures = 0;
    try {
      while (this.id === id && !signal.aborted && Date.now() < end) {
        try {
          const result = await this.send({ action: 'loginEvents', id, cursor: this.cursor }, signal);
          if (this.id !== id) return;
          if (result.kind !== 'loginEvents')
            throw new CloudProblem({ key: 'cloud.workspace.configuration.login.noUpdates' });
          failures = 0;
          this.cursor = result.cursor;
          for (const event of result.events) this.apply(event);
          if (this.result()) return;
        } catch (error) {
          if (++failures > ProviderLogin.toleratedFailures) throw error;
        }
        await WorkspacePolicy.pause(ProviderLogin.pollMs * (failures + 1), signal);
      }
      if (this.id === id) throw new CloudProblem({ key: 'cloud.workspace.configuration.login.expired' });
    } catch (error) {
      if (!signal.aborted && this.id === id) {
        this.result.set('error');
        this.problem.set(CloudProblem.of(error, 'cloud.workspace.configuration.login.failed'));
      }
    }
  }

  private apply(event: LoginEvent): void {
    switch (event.type) {
      case 'auth_url':
        this.authUrl.set(this.httpsLink(event.url));
        this.instructions.set(event.instructions ?? '');
        break;
      case 'device_code': {
        const url = this.httpsLink(event.verificationUri);
        if (url) this.device.set({ url, code: event.userCode });
        break;
      }
      case 'prompt':
        this.prompt.set(event);
        break;
      case 'prompt_end':
        if (this.prompt()?.promptId === event.promptId) this.prompt.set(null);
        break;
      case 'progress':
      case 'info':
        this.progress.set(event.message);
        break;
      case 'done':
        this.ended = true;
        this.result.set('done');
        break;
      case 'error':
        this.ended = true;
        this.result.set('error');
        this.problem.set({ text: event.message });
        break;
    }
  }

  private httpsLink(value: string): string | null {
    const url = URL.parse(value);
    return url?.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  }
}
