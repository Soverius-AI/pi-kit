import { Component, inject, input, output } from '@angular/core';
import { isDeviceConnection, isLocalExecution } from '@pi-kit/api';
import { PkIcon, PkTip, PkViewportMenu } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { harnessName } from '@pi-kit/protocol';
import { ThreadsStore } from '@pi-kit/threads/data';

export const canChooseThreadEngine = () => isLocalExecution() && !isDeviceConnection();

/** The default action stays with the caller. Only this menu opts a single new thread into another engine. */
@Component({
  selector: 'pk-thread-engine-menu',
  imports: [PkIcon, PkTip, PkViewportMenu, TranslocoPipe],
  templateUrl: './thread-engine-menu.html',
})
export class ThreadEngineMenu {
  readonly compact = input(false);
  readonly opened = output<string>();
  protected readonly piName = harnessName({ kind: 'pi' });
  protected readonly freehandName = harnessName({ kind: 'freehand' });
  protected readonly store = inject(ThreadsStore);
  protected readonly localEngines = canChooseThreadEngine();
  protected async create(kind: 'pi' | 'freehand'): Promise<void> {
    if (!this.localEngines || !this.store.workspace()) return;
    const thread = await this.store.create(undefined, undefined, undefined, { kind }).catch(() => undefined);
    if (thread) this.opened.emit(thread.id);
  }
}
