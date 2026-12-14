import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { EnvironmentsStore } from '@pi-kit/data-access';
import { PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import { MachineDirectory } from '@pi-kit/threads/api';

/** Keep the local workbench mounted and inert behind the sandboxed Cloud view. */
@Component({
  selector: 'pk-cloud-workbench-bar',
  imports: [PkIcon, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #surface [attr.aria-label]="machine().name" (cancel)="$event.preventDefault()">
      <header>
        <button type="button" class="btn btn-ghost btn-sm" data-testid="cloud-return" (click)="directory.back()">
          <pk-icon name="back" size="16" />
          <span class="truncate">{{
            'environments.projects.backToEntry'
              | transloco
                : {
                    name:
                      (env.context.remote ? env.ownerName() : directory.entryName() || env.ownerName()) ||
                      ('environments.switch.thisComputer' | transloco),
                  }
          }}</span>
        </button>
        <strong class="flex items-center gap-2 min-w-0" data-testid="cloud-active">
          <pk-icon name="monitor" size="16" />
          <span class="truncate">{{ machine().name }}</span>
        </strong>
        <span class="team truncate text-muted"
          >{{ machine().teamName }} · {{ 'settings.remoteAccessSection.cloud.title' | transloco }}</span
        >
      </header>
      <div class="flex items-center justify-center gap-2 h-full text-muted" role="status">
        <span class="loading loading-spinner loading-sm"></span>
        {{ 'settings.remoteAccessSection.cloudLink.connecting' | transloco }}
      </div>
    </dialog>
  `,
  styles: `
    dialog {
      margin: 0;
      padding: 0;
      border: none;
      width: 100%;
      height: 100%;
      max-width: none;
      max-height: none;
      overflow: hidden;
      background: var(--color-base-100);
      color: inherit;
      font-size: 13px;
    }
    header {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
      align-items: center;
      gap: 12px;
      height: 40px;
      padding-inline: 8px 16px;
      background: var(--color-base-200);
      border-bottom: 1px solid var(--color-base-300);
    }
    button {
      justify-self: start;
      max-width: 100%;
    }
    strong {
      max-width: 40vw;
    }
    .team {
      justify-self: end;
      font-size: 12px;
    }
    @media (max-width: 650px) {
      header {
        grid-template-columns: minmax(0, 1fr) auto;
      }
      .team {
        display: none;
      }
    }
  `,
})
export class CloudWorkbenchBar {
  readonly machine = input.required<{ name: string; teamName: string }>();
  protected readonly env = inject(EnvironmentsStore);
  protected readonly directory = inject(MachineDirectory);
  private readonly surface = viewChild.required<ElementRef<HTMLDialogElement>>('surface');
  constructor() {
    afterNextRender(() => this.surface().nativeElement.showModal());
  }
}
