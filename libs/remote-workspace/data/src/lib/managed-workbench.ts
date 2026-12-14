import { Language } from '@pi-kit/i18n';
import { inject, Injectable } from '@angular/core';
import { CloudHttp, CloudProblem, CloudRequestError } from '@pi-kit/remote-cloud-http';
import { CloudNativeError, CloudPlatform } from '@pi-kit/remote-platform';
import { RemoteCapabilityTokenSchema, RemoteTeamIdSchema, RemoteThreadIdSchema } from '@pi-kit/remote-protocol';

@Injectable({ providedIn: 'root' })
export class ManagedWorkbench {
  private readonly platform = inject(CloudPlatform);
  private readonly language = inject(Language);

  async open(origin: string, host: string, thread: string): Promise<void> {
    const address = new URL('/workbench/' + RemoteTeamIdSchema.parse(host), origin);
    address.searchParams.set('thread', RemoteThreadIdSchema.parse(thread));
    address.searchParams.set('lang', this.language.code());
    const result = await new CloudHttp().json(
      '/hosts/' + host + '/workbench-ticket',
      { method: 'POST' },
      (response) => new CloudRequestError(response.status, { key: 'cloud.workspace.workbench.failed' }),
    );
    const token = RemoteCapabilityTokenSchema.parse((result as { token?: unknown }).token);
    try {
      await this.platform.openWorkbench(address.href, token);
    } catch (error) {
      throw new CloudProblem({ key: CloudNativeError.key(error, 'cloud.workspace.workbench.failed') });
    }
  }
}
