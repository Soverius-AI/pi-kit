import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { Component, OnDestroy, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { PkIcon, PkNotice } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { CloudHostSetupLink, parseCloudOrigin, type RemoteEnrollment } from '@pi-kit/remote-protocol';
import { CloudTextPipe, QrImage } from '@pi-kit/remote-ui';
import type { PendingEnrollment } from '@pi-kit/remote-workspace/data';
import { DesktopDownload } from './desktop-download';

/**
 * The Connect step. Guided modes work with a one-time setup code that the computer asks for; it never goes into a command.
 * Desktop: two places, "In this browser" and "On your computer". On a phone the QR code leads the browser card (the person is on a
 * second device) and the setup code follows as the fallback; on a larger screen the masked code with its copy action comes first and the
 * QR code stays behind a toggle. CLI only and Docker: one card in the order things happen, run the install command, then answer its
 * prompt with the setup code. The code block carries the privacy note, the expiry and the renew button and is rendered once per mode.
 * Manual modes show the connector values once. The live line at the end says whether the computer has arrived.
 */
@Component({
  selector: 'pk-computer-connect',
  imports: [DatePipe, NgTemplateOutlet, PkIcon, PkNotice, QrImage, TranslocoPipe, CloudTextPipe, DesktopDownload],
  templateUrl: './computer-connect.html',
  styles: `
    :host {
      display: grid;
      gap: 1rem;
      overflow-wrap: anywhere;
    }
    .places {
      display: grid;
      gap: 1rem;
    }
    .place {
      display: grid;
      gap: 1rem;
      min-width: 0;
      padding: 1rem;
      border: 1px solid var(--pk-outline);
      border-radius: 12px;
      background: var(--color-base-100);
    }
    .place-head {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0;
      font-size: 15px;
      line-height: 22px;
      font-weight: 500;
    }
    .place-head .pk-icon {
      width: 18px;
      height: 18px;
      color: var(--pk-muted);
    }
    .there .place-head .pk-icon {
      color: var(--color-info);
    }
    .task {
      display: grid;
      gap: 0.5rem;
      min-width: 0;
    }
    .task > p {
      margin: 0;
      color: var(--color-base-content);
    }
    .hint,
    .muted {
      color: var(--pk-muted);
      font-size: 13px;
      line-height: 18px;
    }
    .cmd {
      display: block;
      margin: 0;
      padding: 0.5rem 0.75rem;
      overflow-x: auto;
      border: 1px solid var(--pk-hair);
      border-radius: 8px;
      background: var(--color-base-200);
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
      max-width: 32rem;
    }
    .code-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem;
    }
    .code-row input {
      flex: 1 1 12rem;
      min-width: 0;
    }
    ol.steps {
      display: grid;
      gap: 1rem;
      margin: 0;
      padding-inline-start: 1.5rem;
      list-style: decimal;
    }
    ol.steps > li {
      min-width: 0;
    }
    ol.steps > li::marker {
      font-weight: 500;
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
    details.qr > :not(summary) {
      margin-top: 0.75rem;
    }
    details.qr > .qr-help {
      color: var(--color-base-content);
    }
    details.qr pk-qr-image {
      display: block;
      justify-self: start;
    }
    .expiry {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.5rem 0.75rem;
    }
    .expiry pk-notice {
      flex-basis: 100%;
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
    @media (max-width: 600px) {
      .place {
        padding: 0.875rem;
      }
      /* The copy buttons are the actions of this step on a phone: thumb-sized. */
      .actions .btn-sm,
      .code-row .btn-sm,
      .expiry .btn-sm {
        height: auto;
        min-height: 2.5rem;
      }
      /* The QR code is the thing to scan: centered and large enough for a camera, still within a 320px screen. */
      details.qr pk-qr-image {
        justify-self: center;
        max-width: 100%;
      }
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
  /** Phone-sized screen: the person is most likely on a second device, so the QR code leads and starts open; the code follows. */
  private readonly media = typeof matchMedia === 'function' ? matchMedia('(max-width: 600px)') : undefined;
  protected readonly phone = signal(this.media?.matches ?? false);
  private readonly onMedia = (event: MediaQueryListEvent) => this.phone.set(event.matches);
  protected readonly qrOpen = linkedSignal(() => this.phone());
  protected readonly codeId = 'pk-connect-setup-code';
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

  constructor() {
    this.media?.addEventListener?.('change', this.onMedia);
  }

  ngOnDestroy(): void {
    clearInterval(this.clock);
    this.media?.removeEventListener?.('change', this.onMedia);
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
