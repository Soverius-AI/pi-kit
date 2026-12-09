import { Component, computed, input, OnDestroy, output, signal } from '@angular/core';
import type {
  RemoteCloud,
  RemoteTransferAddress,
  RemoteTransferPreview,
  RemoteTransferReceipt,
} from '@pi-kit/remote-protocol';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudProblem, type CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudDialog, CloudTextPipe } from '@pi-kit/remote-ui';
import { SessionTransferApi, type WorkspaceLocation } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-session-transfer',
  imports: [CloudDialog, TranslocoPipe, CloudTextPipe],
  templateUrl: './session-transfer.html',
  styleUrl: './session-transfer.css',
})
export class SessionTransfer implements OnDestroy {
  private readonly api = new SessionTransferApi();
  readonly account = input.required<RemoteCloud>();
  readonly source = input.required<Required<WorkspaceLocation>>();
  readonly closed = output();
  readonly opened = output<WorkspaceLocation>();

  protected readonly destination = signal('');
  protected readonly preview = signal<RemoteTransferPreview | null>(null);
  protected readonly receipt = signal<RemoteTransferReceipt | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<CloudMessage | null>(null);
  protected readonly candidates = computed(() =>
    this.account().remotes.filter(
      (remote) =>
        remote.teamId === this.source().team &&
        remote.id !== this.source().host &&
        remote.connected &&
        remote.canControl !== false,
    ),
  );
  protected readonly target = computed(() => this.candidates().find(({ id }) => id === this.destination()));
  private readonly scope = new AbortController();

  ngOnDestroy(): void {
    this.scope.abort();
  }

  protected selectDestination(id: string): void {
    this.destination.set(id);
    this.preview.set(null);
    this.receipt.set(null);
    this.error.set(null);
  }

  protected async check(): Promise<void> {
    const address = this.address();
    if (!address) return;
    this.preview.set(null);
    await this.run(async () => this.preview.set(await this.api.inspect(address, this.scope.signal)));
  }

  protected async copy(): Promise<void> {
    const address = this.address();
    const preview = this.preview();
    if (!address || !preview) return;
    await this.run(async () => this.receipt.set(await this.api.confirm(address, preview, this.scope.signal)));
  }

  protected openDestination(receipt: RemoteTransferReceipt): void {
    this.opened.emit({
      team: this.source().team,
      host: this.destination(),
      thread: receipt.thread,
      title: receipt.title,
    });
  }

  private address(): RemoteTransferAddress | undefined {
    const source = this.source();
    const target = this.target();
    if (!target || this.busy()) return;
    return { source: source.host, thread: source.thread, destination: target.id };
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.error.set(null);
    this.busy.set(true);
    try {
      await action();
    } catch (error) {
      if (!this.scope.signal.aborted) this.error.set(CloudProblem.of(error, 'cloud.workspace.transfer.failed'));
    } finally {
      if (!this.scope.signal.aborted) this.busy.set(false);
    }
  }
}
