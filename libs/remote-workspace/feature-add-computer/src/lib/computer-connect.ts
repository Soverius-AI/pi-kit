import { DatePipe } from '@angular/common';
import { Component, OnDestroy, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudHostSetupLink, parseCloudOrigin, type RemoteEnrollment } from '@pi-kit/remote-protocol';
import { CloudTextPipe, QrImage } from '@pi-kit/remote-ui';
import type { PendingEnrollment } from '@pi-kit/remote-workspace/data';
import { DesktopDownload } from './desktop-download';

/**
 * The Connect step: what to do in this browser and what to do on the computer, in order, for the chosen way of running pi-kit.
 * Guided modes (desktop, CLI only, Docker) work with a one-time setup code that the computer asks for; it never goes into a command.
 * Manual modes show the connector values once. The live line at the end says whether the computer has arrived.
 */
@Component({
  selector: 'pk-computer-connect',
  imports: [DatePipe, PkIcon, PkNotice, QrImage, TranslocoPipe, CloudTextPipe, DesktopDownload],
  templateUrl: './computer-connect.html',
  styles: `
    :host {
      display: grid;
      gap: 1rem;
      overflow-wrap: anywhere;
    }
    .guide {
      display: grid;
      gap: 1rem;
      margin: 0;
      padding: 0;
      list-style: none;
      counter-reset: guide;
    }
    .guide > li {
      display: grid;
      grid-template-columns: 24px minmax(0, 1fr);
      column-gap: 12px;
      align-items: start;
    }
    .guide > li::before {
      counter-increment: guide;
      content: counter(guide);
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      border: 1.5px solid var(--pk-outline);
      border-radius: 9999px;
      font-size: 12px;
      line-height: 1;
      color: var(--pk-muted);
    }
    .guide .body {
      display: grid;
      gap: 0.5rem;
      min-width: 0;
      padding-top: 2px;
    }
    .guide .body > p {
      margin: 0;
      color: var(--color-base-content);
    }
    .where {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      justify-self: start;
    }
    .cmd {
      display: block;
      margin: 0;
      padding: 0.5rem 0.75rem;
      overflow-x: auto;
      border: 1px solid var(--pk-hair);
      border-radius: 8px;
      background: var(--color-base-100);
      font-size: 12px;
      line-height: 18px;
      white-space: pre-wrap;
      user-select: all;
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
    .code-field {
      display: grid;
      gap: 0.5rem;
      max-width: 28rem;
    }
    .code-field input {
      width: 100%;
    }
    details.more > summary {
      cursor: pointer;
      color: var(--pk-muted);
    }
    details.more > :not(summary) {
      margin-top: 0.5rem;
    }
    details.more ul {
      display: grid;
      gap: 0.35rem;
      padding-left: 1.1rem;
      list-style: disc;
    }
    .qr {
      display: grid;
      gap: 0.5rem;
      justify-items: start;
    }
    .expiry {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 0.75rem;
    }
    .live {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 0.75rem;
      padding: 0.75rem 1rem;
      border: 1px solid var(--pk-outline);
      border-radius: 10px;
      background: var(--color-base-100);
      font-weight: 500;
    }
    .live small {
      flex-basis: 100%;
      color: var(--pk-muted);
      font-weight: 400;
    }
    ol.plain {
      display: grid;
      gap: 0.4rem;
      padding-left: 1.25rem;
      list-style: decimal;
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
  protected readonly copied = linkedSignal<PendingEnrollment, { key: string } | null>({
    source: this.pending,
    computation: () => null,
  });
  /** On a phone-sized screen the person is most likely on a second device: the QR code starts open, the setup code stays one tap away. */
  protected readonly qrOpen = signal(typeof matchMedia === 'function' && matchMedia('(max-width: 600px)').matches);
  private readonly now = signal(Date.now());
  private readonly clock = setInterval(() => this.now.set(Date.now()), 15_000);
  protected readonly expired = computed(() => {
    const grant = this.pending().grant;
    return !!grant && grant.expiresAt <= this.now();
  });
  protected readonly origin = computed(() => parseCloudOrigin(this.relayOrigin()) ?? this.relayOrigin());
  protected readonly qr = computed(() => {
    const { grant, mode } = this.pending();
    const origin = parseCloudOrigin(this.relayOrigin());
    return grant && origin && mode === 'desktop' ? CloudHostSetupLink.format({ origin, code: grant.code }) : undefined;
  });
  private readonly commandOrigin = computed(() => {
    const origin = parseCloudOrigin(this.relayOrigin());
    return origin && /^https:\/\/[a-z0-9.:-]+$/i.test(origin) ? origin : '';
  });
  protected readonly installCommand = computed(() => {
    const origin = this.commandOrigin();
    const mode = this.pending().mode;
    if (!origin || (mode !== 'docker' && mode !== 'headless')) return '';
    return `curl -fsSL ${origin}/install-workspace.sh | sh -s -- ${origin} ${mode}`;
  });
  /** Links an installed pi-kit CLI to Cloud; the CLI asks for the setup code itself. */
  protected readonly connectCommand = computed(() => {
    const origin = this.commandOrigin();
    return origin ? `pi-kit remote cloud connect --url ${origin}` : '';
  });
  protected readonly serviceCommand = 'pi-kit service install';
  protected readonly serveCommand = 'pi-kit serve';

  ngOnDestroy(): void {
    clearInterval(this.clock);
  }

  protected toggleQr(details: HTMLDetailsElement): void {
    this.qrOpen.set(details.open);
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
