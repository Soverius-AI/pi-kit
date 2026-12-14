import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { cloudWorkbenchHost, isLocalExecution } from '@pi-kit/api';
import { CdkMenu, CdkMenuItemCheckbox, CdkMenuTrigger } from '@angular/cdk/menu';
import { Component, computed, inject } from '@angular/core';
import { UiStore } from '@pi-kit/data-access';
import { PkIcon, PkSafeOverlay, PkSegmented, PkTip, type PkSegmentOption } from '@pi-kit/design-system';
import { ThreadsStore } from '@pi-kit/threads/api';
import { ShellStore } from './shell.store';

/**
 * The header's side panel switch: one toggle button per panel (tree, files, changes, terminal, agents, artifacts), folded into a
 * "…" menu on a narrow header. Which panel is open comes from `UiStore`; which are available comes from `ShellStore`, the selected
 * thread and whether the desktop app offers a browser.
 */
@Component({
  selector: 'pk-panel-switcher',
  imports: [CdkMenu, CdkMenuItemCheckbox, CdkMenuTrigger, PkIcon, PkSegmented, PkTip, PkSafeOverlay, TranslocoPipe],
  template: `
    @if (previewReady()) {
      <button
        class="preview-shortcut btn btn-sm"
        type="button"
        [attr.aria-label]="'artifacts.preview.open' | transloco"
        [attr.aria-pressed]="bus.panel() === 'artifacts'"
        (click)="bus.togglePanel('artifacts')"
      >
        <pk-icon name="browser" />
        <span class="preview-label">{{ 'artifacts.preview.preview' | transloco }}</span>
      </button>
    }
    <pk-segmented
      class="panel-buttons"
      size="sm"
      iconsOnly
      toggle
      clearable
      [label]="'shell.app.sidePanel' | transloco"
      [options]="segments()"
      [value]="bus.panel() ?? undefined"
      (valueChange)="choose($event)"
    />
    <button
      type="button"
      class="panel-pocket btn btn-ghost btn-sm btn-square"
      [attr.aria-label]="'shell.app.sidePanels' | transloco"
      [pkTip]="'shell.app.sidePanels' | transloco"
      [class.btn-active]="!!bus.panel()"
      [cdkMenuTriggerFor]="panelMenu"
    >
      <pk-icon name="more" size="18" />
    </button>
    <ng-template #panelMenu>
      <div cdkMenu pkSafeOverlay class="panel-menu" [attr.aria-label]="'shell.app.sidePanels' | transloco">
        @for (action of actions(); track action.id) {
          <button
            type="button"
            cdkMenuItemCheckbox
            [cdkMenuItemChecked]="bus.panel() === action.id"
            [cdkMenuItemDisabled]="action.disabled"
            [disabled]="action.disabled"
            [title]="action.disabled ? action.unavailable : action.tip"
            (cdkMenuItemTriggered)="bus.togglePanel(action.id)"
          >
            <pk-icon [name]="action.icon" />
            <span>{{ action.label }}</span>
            <span class="check" aria-hidden="true">{{ bus.panel() === action.id ? '✓' : '' }}</span>
          </button>
        }
      </div>
    </ng-template>
  `,
  styles: `
    :host {
      display: block;
      flex: none;
    }
    .panel-pocket,
    .preview-shortcut {
      display: none;
    }
    @container chat-header (max-width: 720px) {
      .panel-buttons {
        display: none;
      }
      :host {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .panel-pocket,
      .preview-shortcut {
        display: inline-flex;
      }
    }
    @container chat-header (max-width: 480px) {
      .preview-shortcut {
        width: 44px;
        height: 44px;
        min-height: 44px;
        padding: 0;
      }
      .preview-label {
        display: none;
      }
    }
    .panel-menu {
      display: flex;
      flex-direction: column;
      min-width: 184px;
      padding: 4px;
      border: 1px solid var(--color-base-300);
      border-radius: var(--radius-box);
      background: var(--color-base-100);
      color: var(--color-base-content);
      box-shadow: var(--pk-shadow);
    }
    .panel-menu button {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-radius: var(--radius-field);
      text-align: left;
      font-size: 13px;
      cursor: pointer;
    }
    .panel-menu button:focus,
    .panel-menu button:hover:not(:disabled) {
      outline: none;
      background: var(--color-base-200);
    }
    .panel-menu button[aria-checked='true'] {
      color: var(--color-primary);
    }
    .panel-menu button:disabled {
      opacity: 0.4;
      cursor: default;
    }
    .check {
      margin-left: auto;
    }
  `,
})
export class PanelSwitcher {
  private readonly i18n = inject(Language);
  protected readonly bus = inject(UiStore);
  private readonly shell = inject(ShellStore);
  private readonly threads = inject(ThreadsStore);
  private readonly cloud = !!cloudWorkbenchHost();
  private readonly browserAvailable = !!window.piKit?.setBrowserViewport;
  protected readonly previewReady = computed(() => {
    const id = this.threads.selectedId();
    return !!id && this.bus.hasPreview(id);
  });
  protected readonly actions = computed(() =>
    [
      {
        id: 'tree' as const,
        icon: 'tree' as const,
        label: this.i18n.t('shell.app.tree'),
        tip: this.i18n.t('shell.app.treeSessionHistory'),
        disabled: this.shell.treeDisabled(),
        unavailable: this.i18n.t('shell.app.treeSessionHistoryOpenAChatOr'),
      },
      {
        id: 'files' as const,
        icon: 'files' as const,
        label: this.i18n.t('shell.app.files'),
        tip: this.i18n.t('shell.app.filesProjectExplorer'),
        disabled: this.shell.filesDisabled(),
        unavailable: this.i18n.t('shell.app.filesProjectExplorerOpenAChatOr'),
      },
      {
        id: 'changes' as const,
        icon: 'changes' as const,
        label: this.i18n.t('shell.app.changes'),
        tip: this.i18n.t('shell.app.changesReviewTheDiff'),
        disabled: this.shell.changesDisabled(),
        unavailable: this.i18n.t('shell.app.changesReviewTheDiffOpenAChat'),
      },
      {
        id: 'terminal' as const,
        icon: 'terminal' as const,
        label: this.i18n.t('shell.app.terminal'),
        tip: this.i18n.t('shell.app.terminalProjectShell'),
        disabled: this.shell.terminalDisabled(),
        unavailable: this.i18n.t('shell.app.terminalProjectShellOpenAChatOr'),
      },
      {
        id: 'agents' as const,
        icon: 'agents' as const,
        label: this.i18n.t('shell.app.agents'),
        tip: this.i18n.t('shell.app.agentsBackgroundAgentsOfThisChat'),
        disabled: !this.threads.selectedId(),
        unavailable: this.i18n.t('shell.app.openAChatToSeeItsAgents'),
      },
      {
        id: 'artifacts' as const,
        icon: 'browser' as const,
        label: this.i18n.t('shell.app.artifacts'),
        tip: this.i18n.t(
          !this.browserAvailable
            ? 'artifacts.preview.separateSession'
            : isLocalExecution()
              ? 'shell.app.artifactsBrowserSharedWithTheAgent'
              : 'shell.app.artifactsBrowserOnThisComputer',
        ),
        disabled: !this.threads.selectedId(),
        unavailable: this.i18n.t('shell.app.openAChatToUseItsBrowser'),
      },
    ].filter((action) => !this.cloud || action.id !== 'terminal'),
  );
  protected readonly segments = computed<PkSegmentOption[]>(() =>
    this.actions().map((action) => ({
      value: action.id,
      label: action.label,
      icon: action.icon,
      tip: action.tip,
      disabled: action.disabled,
      disabledTip: action.unavailable,
    })),
  );

  protected choose(id: string | undefined): void {
    const action = this.actions().find((item) => item.id === id);
    if (action) this.bus.togglePanel(action.id);
    else {
      const open = this.bus.panel();
      if (open) this.bus.togglePanel(open);
    }
  }
}
