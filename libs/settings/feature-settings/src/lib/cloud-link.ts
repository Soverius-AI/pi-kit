import { CdkTrapFocus } from '@angular/cdk/a11y';
import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { ApiClient } from '@pi-kit/api';
import { PkIcon, PkLogo } from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import {
  CloudHostSetupLink,
  CloudOrigin,
  parseCloudOrigin,
  RemoteCapabilityTokenSchema,
  type CloudHostLink,
  type CloudHostLinkSetup,
} from '@pi-kit/remote-protocol';
import { QrCamera, type QrCameraLabels } from '@pi-kit/remote-ui';
import { MachineDirectory } from '@pi-kit/threads/api';
import { CloudHostPolicy } from '@pi-kit/settings/data';

/** The Cloud connection form is embedded in Welcome and opens as a dialog in Settings. */
@Component({
  selector: 'pk-cloud-link',
  imports: [TranslocoPipe, PkIcon, PkLogo, CdkTrapFocus, QrCamera, NgTemplateOutlet],
  templateUrl: './cloud-link.html',
  styleUrl: './cloud-link.css',
})
export class CloudLinkPanel implements OnInit {
  readonly changed = output();
  /** Embedded only: the person pressed Back without connecting. */
  readonly dismissed = output();
  /** Renders the connect form as a card body (the onboarding's Cloud step) instead of the settings section with its dialogs. */
  readonly embedded = input(false);
  private static message(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return text.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');
  }
  /** Whether a setup field entry was meant as a link (an address, or the setup path) rather than a bare code, so the error can say what is wrong with it. */
  private static looksLikeLink(value: string): boolean {
    return /:\/\/|\/setup\//.test(value);
  }
  private readonly bridge = window.piKit;
  protected readonly directory = this.bridge?.signInCloud ? inject(MachineDirectory) : undefined;
  private readonly destroyRef = inject(DestroyRef);
  private readonly policy = CloudHostPolicy.held(inject(ApiClient).client);
  protected readonly teamPolicy = this.policy.status;
  /** This computer's link: `null` when it has none, `undefined` until the status check answered. The section around reads it ("Open pi-kit Cloud" goes to the linked Cloud). */
  readonly link = signal<CloudHostLink | null | undefined>(undefined);
  protected readonly host = computed(() => {
    const link = this.link();
    return link ? new URL(link.origin).host : '';
  });
  protected readonly busy = signal(false);
  protected readonly loadError = signal<string | undefined>(undefined);
  /** A failed lookup allows manual opening but cannot authorize a new connection. */
  readonly linkPending = computed(() => this.link() === undefined && this.loadError() === undefined);
  protected readonly dialog = signal<'connect' | 'disconnect' | undefined>(undefined);
  protected readonly dialogError = signal<string | undefined>(undefined);
  protected readonly origin = signal(CloudOrigin.hosted);
  protected readonly code = signal('');
  /** Where the address and the code came from when they were not typed: the hint under the fields says so. */
  protected readonly setupSource = signal<'qr' | 'link' | undefined>(undefined);
  /** The Cloud this computer links to when Connect is pressed; `custom` marks any Cloud other than the hosted pi-kit Cloud. */
  protected readonly destination = computed(() => {
    const origin = parseCloudOrigin(this.origin());
    return origin ? { host: new URL(origin).host, custom: origin !== CloudOrigin.hosted } : undefined;
  });
  protected readonly scanning = signal(false);
  /** Embedded: "Change Cloud address" is open (it also opens by itself while the address is invalid). */
  protected readonly originOpen = signal(false);
  protected readonly acceptsSetupQr = (value: string): boolean => !!CloudHostSetupLink.parse(value);
  private readonly language = inject(Language);
  protected readonly cameraLabels = computed<QrCameraLabels>(() => ({
    preview: this.language.t('settings.remoteAccessSection.cloudLink.camera.preview'),
    chooseImage: this.language.t('settings.remoteAccessSection.cloudLink.camera.chooseImage'),
    opening: this.language.t('settings.remoteAccessSection.cloudLink.camera.opening'),
    scanning: this.language.t('settings.remoteAccessSection.cloudLink.camera.scanning'),
    invalid: this.language.t('settings.remoteAccessSection.cloudLink.invalidQr'),
    unreadable: this.language.t('settings.remoteAccessSection.cloudLink.camera.unreadable'),
    unavailable: this.language.t('settings.remoteAccessSection.cloudLink.camera.unavailable'),
    blocked: this.language.t('settings.remoteAccessSection.cloudLink.camera.blocked'),
  }));
  protected readonly checked = signal(false);
  protected readonly originInvalid = computed(() => this.checked() && !parseCloudOrigin(this.origin()));
  protected readonly codeInvalid = computed(
    () => this.checked() && !RemoteCapabilityTokenSchema.safeParse(this.code().trim()).success,
  );
  protected readonly codeLooksLikeLink = computed(() => CloudLinkPanel.looksLikeLink(this.code()));

  ngOnInit(): void {
    this.destroyRef.onDestroy(() => this.code.set(''));
    void this.refresh();
  }

  protected async refresh(): Promise<void> {
    if (!this.bridge?.getCloudLink || this.busy()) return;
    this.busy.set(true);
    this.loadError.set(undefined);
    try {
      const link = await this.bridge.getCloudLink();
      if (this.destroyRef.destroyed) return;
      this.usageSharing.set(undefined);
      this.link.set(link);
      this.policy.link(!!link);
      this.usageSharing.set(link && this.bridge.cloudUsage ? await this.bridge.cloudUsage(link.id) : undefined);
      this.agents.set(link && this.bridge.cloudAcp ? await this.bridge.cloudAcp(link.id) : []);
    } catch (error) {
      if (!this.destroyRef.destroyed) this.loadError.set(CloudLinkPanel.message(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected readonly usageSharing = signal<boolean | undefined>(undefined);
  protected async toggleUsage(control: HTMLInputElement): Promise<void> {
    const link = this.link();
    if (!link || !this.bridge?.cloudUsage || this.busy()) return;
    this.busy.set(true);
    this.loadError.set(undefined);
    try {
      this.usageSharing.set(await this.bridge.cloudUsage(link.id, control.checked));
    } catch (error) {
      control.checked = !!this.usageSharing();
      this.loadError.set(CloudLinkPanel.message(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected readonly agents = signal<{ id: string; name: string; enabled: boolean }[]>([]);
  protected async toggleAgent(id: string): Promise<void> {
    const link = this.link();
    if (!link || !this.bridge?.cloudAcp || this.busy()) return;
    const ids = this.agents()
      .filter((agent) => (agent.id === id ? !agent.enabled : agent.enabled))
      .map((agent) => agent.id);
    this.busy.set(true);
    this.loadError.set(undefined);
    try {
      this.agents.set(await this.bridge.cloudAcp(link.id, ids));
    } catch (error) {
      this.loadError.set(CloudLinkPanel.message(error));
    } finally {
      this.busy.set(false);
    }
  }
  protected openConnect(): void {
    this.reset();
    this.dialog.set('connect');
  }

  protected openDisconnect(): void {
    this.reset();
    this.dialog.set('disconnect');
  }

  protected close(): void {
    if (this.busy()) return;
    this.dialog.set(undefined);
    this.reset();
  }

  protected useSetupQr(value: string): void {
    const setup = CloudHostSetupLink.parse(value);
    if (!setup || !this.scanning()) return;
    this.applySetup(setup, 'qr');
    this.scanning.set(false);
  }

  protected enterOrigin(value: string): void {
    this.origin.set(value);
    this.setupSource.set(undefined);
  }

  /** Embedded: Enter in a field does not connect; only the Connect button does. The dialog keeps the usual form behaviour. */
  protected guardEnter(event: Event): void {
    if (this.embedded()) event.preventDefault();
  }

  /**
   * The setup field takes the bare setup code or the full setup link copied from the browser page. A link fills the Cloud address too, so a
   * custom Cloud is visible before Connect; a link that is not a desktop setup link is kept as typed and marked invalid at once. Nothing connects here.
   */
  protected enterCode(field: HTMLInputElement): void {
    const value = field.value;
    const setup = CloudHostSetupLink.parse(value);
    if (setup) {
      this.applySetup(setup, 'link');
      // The field keeps only the code (masked), also when the same link is pasted twice and the signal does not change.
      field.value = setup.code;
      return;
    }
    this.code.set(value);
    this.setupSource.set(undefined);
    if (CloudLinkPanel.looksLikeLink(value)) this.checked.set(true);
  }

  private applySetup(setup: CloudHostLinkSetup, source: 'qr' | 'link'): void {
    this.origin.set(setup.origin);
    this.code.set(setup.code);
    this.setupSource.set(source);
    this.checked.set(false);
    this.dialogError.set(undefined);
  }

  protected async connect(): Promise<void> {
    if (!this.bridge?.connectCloudLink || this.link() !== null || this.busy() || this.scanning()) return;
    this.checked.set(true);
    const origin = parseCloudOrigin(this.origin());
    const code = this.code().trim();
    if (!origin || !RemoteCapabilityTokenSchema.safeParse(code).success) return;
    this.busy.set(true);
    this.dialogError.set(undefined);
    try {
      await this.bridge.connectCloudLink({ origin, code });
      this.changed.emit();
      void this.directory?.refresh();
      this.code.set('');
      this.busy.set(false);
      this.close();
      await this.refresh();
    } catch (error) {
      if (!this.destroyRef.destroyed) this.dialogError.set(CloudLinkPanel.message(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected async disconnect(): Promise<void> {
    if (!this.bridge?.disconnectCloudLink || this.busy()) return;
    this.busy.set(true);
    this.dialogError.set(undefined);
    try {
      await this.bridge.disconnectCloudLink();
      this.changed.emit();
      void this.directory?.refresh();
      this.link.set(null);
      this.policy.link(false);
      this.busy.set(false);
      this.close();
    } catch (error) {
      if (!this.destroyRef.destroyed) this.dialogError.set(CloudLinkPanel.message(error));
    } finally {
      this.busy.set(false);
    }
  }

  private reset(): void {
    this.scanning.set(false);
    this.origin.set(CloudOrigin.hosted);
    this.code.set('');
    this.setupSource.set(undefined);
    this.checked.set(false);
    this.originOpen.set(false);
    this.dialogError.set(undefined);
  }
}
