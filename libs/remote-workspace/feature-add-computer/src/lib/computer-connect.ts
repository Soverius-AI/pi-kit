import { DatePipe } from '@angular/common';
import { Component, OnDestroy, computed, inject, input, output, signal } from '@angular/core';
import { PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type { CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudHostSetupLink, parseCloudOrigin, type RemoteEnrollment } from '@pi-kit/remote-protocol';
import { CloudTextPipe, QrImage } from '@pi-kit/remote-ui';
import type { PendingEnrollment } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-computer-connect',
  imports: [DatePipe, PkNotice, QrImage, TranslocoPipe, CloudTextPipe],
  templateUrl: './computer-connect.html',
  styles: `
    :host {
      display: grid;
      gap: 0.9rem;
      overflow-wrap: anywhere;
    }
    ol {
      display: grid;
      gap: 0.4rem;
      padding-left: 1.25rem;
      list-style: decimal;
    }
    .values {
      display: grid;
      gap: 0.4rem;
      margin-top: 0.5rem;
    }
    .values pre,
    .values code {
      padding: 0.5rem 0.75rem;
      overflow-x: auto;
      border-radius: 8px;
      background: var(--color-base-200);
      font-size: 12px;
      white-space: pre-wrap;
    }
    .live {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      font-weight: 500;
    }
  `,
})
export class ComputerConnect implements OnDestroy {
  readonly pending = input.required<PendingEnrollment>();
  readonly relayOrigin = input.required<string>();
  readonly connected = input(false);
  readonly projectReady = input(false);
  readonly busy = input(false);
  readonly renew = output();

  protected readonly locale = inject(Language).locale;
  protected readonly copied = signal<CloudMessage | null>(null);
  private readonly now = signal(Date.now());
  private readonly clock = setInterval(() => this.now.set(Date.now()), 15_000);
  protected readonly expired = computed(() => {
    const grant = this.pending().grant;
    return !!grant && grant.expiresAt <= this.now();
  });
  protected readonly qr = computed(() => {
    const { grant, mode } = this.pending();
    const origin = parseCloudOrigin(this.relayOrigin());
    return grant && origin && mode === 'desktop' ? CloudHostSetupLink.format({ origin, code: grant.code }) : undefined;
  });
  protected readonly installCommand = computed(() => {
    const origin = parseCloudOrigin(this.relayOrigin());
    const mode = this.pending().mode;
    if (!origin || !/^https:\/\/[a-z0-9.:-]+$/i.test(origin) || (mode !== 'docker' && mode !== 'headless')) return '';
    return `curl -fsSL ${origin}/install-workspace.sh | sh -s -- ${origin} ${mode}`;
  });

  ngOnDestroy(): void {
    clearInterval(this.clock);
  }

  protected connectorSetup(grant: RemoteEnrollment): string {
    return [
      `PI_KIT_REMOTE_URL=${this.relayOrigin()}`,
      `PI_KIT_REMOTE_HOST_ID=${grant.id}`,
      `PI_KIT_REMOTE_CONNECTOR_KEY=${grant.connectorKey}`,
    ].join('\n');
  }

  protected dockerName(grant: RemoteEnrollment): string {
    return `pikit-${grant.id}`;
  }

  protected dockerEnvironment(grant: RemoteEnrollment): string {
    return [
      `PI_KIT_REMOTE_URL=${this.relayOrigin()}`,
      `PI_KIT_REMOTE_HOST_ID=${grant.id}`,
      `PI_KIT_REMOTE_CONNECTOR_KEY_FILE=\${HOME}/.config/pi-kit/workspaces/${this.dockerName(grant)}.key`,
      'PI_KIT_WORKSPACE_CONTROL=1',
      'PI_KIT_WORKSPACE_PROJECTS=project',
    ].join('\n');
  }

  protected dockerCommand(grant: RemoteEnrollment): string {
    const name = this.dockerName(grant);
    return `docker compose -f infra/workspace/compose.yaml --env-file "$HOME/.config/pi-kit/workspaces/${name}.env" -p ${name}`;
  }

  protected async copy(value: string, success: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      this.copied.set({ key: success });
    } catch {
      this.copied.set({ key: 'cloud.workspace.setup.connect.copyFailed' });
    }
  }
}
