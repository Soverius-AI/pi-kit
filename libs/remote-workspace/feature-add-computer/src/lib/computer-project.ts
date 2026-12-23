import { Component, computed, input, output, signal } from '@angular/core';
import { PkChoice, PkIcon, type PkIconName } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteWorkspaceSetup } from '@pi-kit/remote-protocol';
import { CloudDialog } from '@pi-kit/remote-ui';
import { WorkspaceCheckoutForm } from '@pi-kit/remote-workspace/feature-setup';

type ProjectSource = 'repository' | 'empty' | 'existing';
type SourceChoice = { kind: ProjectSource; icon: PkIconName; title: string; help: string };

/** Only folders already approved for Cloud on this computer appear in the existing project picker. */
@Component({
  selector: 'pk-computer-project',
  imports: [CloudDialog, PkChoice, PkIcon, TranslocoPipe, WorkspaceCheckoutForm],
  host: { style: 'display: grid; gap: 1rem' },
  template: `
    @let setup = workspace();
    @if (setup?.projects?.length) {
      <section class="pk-wizard-box" role="status" data-testid="ready-projects">
        <div class="pk-wizard-summary">
          <span class="tile ok" aria-hidden="true"><pk-icon name="check" size="20" /></span>
          <div class="nm">
            {{ 'cloud.workspace.setup.project.ready' | transloco: { projects: setup?.projects.join(', ') } }}
          </div>
        </div>
      </section>
    }
    @if (setup?.cloningProject; as cloning) {
      <p role="status">{{ 'cloud.workspace.checkout.cloningInto' | transloco: { project: cloning } }}</p>
    }
    @if (lead(); as first) {
      <div
        class="pk-wizard-choices"
        role="group"
        [attr.aria-label]="'cloud.workspace.setup.project.choices' | transloco"
      >
        <button
          pkChoice
          indicator="chevron"
          class="pk-wizard-choice"
          [pressed]="source() === first.kind"
          [attr.data-testid]="'project-source-' + first.kind"
          (click)="source.set(first.kind)"
        >
          <ng-container tile><pk-icon [name]="first.icon" size="20" /></ng-container>
          <ng-container t>{{ first.title | transloco }}</ng-container>
          <ng-container d>{{ first.help | transloco }}</ng-container>
        </button>
        @if (rest().length) {
          <div class="pk-wizard-ways">
            @for (way of rest(); track way.kind) {
              <button
                pkChoice
                indicator="chevron"
                class="pk-wizard-way"
                [pressed]="source() === way.kind"
                [attr.data-testid]="'project-source-' + way.kind"
                (click)="source.set(way.kind)"
              >
                <ng-container tile><pk-icon [name]="way.icon" size="18" /></ng-container>
                <ng-container t>{{ way.title | transloco }}</ng-container>
                <ng-container d>{{ way.help | transloco }}</ng-container>
              </button>
            }
          </div>
        }
      </div>
    } @else {
      <p>{{ 'cloud.workspace.setup.project.unavailable' | transloco }}</p>
    }
    @if (source(); as kind) {
      @if (kind === 'existing') {
        <pk-cloud-dialog
          [heading]="'cloud.workspace.setup.project.existing' | transloco"
          [closeLabel]="'cloud.common.close' | transloco"
          (dismissed)="source.set(null)"
        >
          <div class="grid gap-2">
            @for (project of setup?.projects; track project) {
              <button type="button" class="btn justify-start" (click)="select(project)">
                <pk-icon name="folder" /> {{ project }}
              </button>
            }
          </div>
        </pk-cloud-dialog>
      } @else {
        <pk-cloud-dialog
          [heading]="
            (kind === 'empty' ? 'cloud.workspace.setup.project.empty' : 'cloud.workspace.setup.project.clone')
              | transloco
          "
          [closeLabel]="'cloud.common.close' | transloco"
          [busy]="form.submitting()"
          (dismissed)="source.set(null)"
        >
          <pk-workspace-checkout-form
            #form
            [host]="host()"
            [hostName]="hostName()"
            [projects]="setup?.cloneProjects ?? []"
            [readyProjects]="setup?.projects ?? []"
            [addProject]="kind === 'empty' || !setup?.cloneProjects?.length"
            [canCreateEmpty]="canCreateEmpty()"
            [source]="kind"
            [embedded]="true"
            (closed)="source.set(null)"
            (completed)="select($event)"
          />
        </pk-cloud-dialog>
      }
    }
  `,
})
export class ComputerProject {
  readonly host = input.required<string>();
  readonly hostName = input.required<string>();
  readonly workspace = input<RemoteWorkspaceSetup>();
  readonly completed = output<string>();
  protected readonly source = signal<ProjectSource | null>(null);

  protected select(project: string): void {
    this.source.set(null);
    this.completed.emit(project);
  }

  protected readonly canClone = computed(() => {
    const setup = this.workspace();
    return !!setup?.cloneProjects && (setup.cloneProjects.length > 0 || !!setup.canAddProjects);
  });
  protected readonly canCreateEmpty = computed(() => {
    const setup = this.workspace();
    return !!setup?.cloneProjects && !!setup.canAddProjects && !!setup.canCreateEmptyProjects;
  });
  /** The first permitted action becomes the primary choice. */
  private readonly sources = computed(() => {
    const choices: SourceChoice[] = [];
    if (this.canCreateEmpty()) {
      choices.push({
        kind: 'empty',
        icon: 'folder-plus',
        title: 'cloud.workspace.setup.project.empty',
        help: 'cloud.workspace.setup.project.emptyHelp',
      });
    }
    if (this.canClone()) {
      choices.push({
        kind: 'repository',
        icon: 'git-branch',
        title: 'cloud.workspace.setup.project.clone',
        help: 'cloud.workspace.setup.project.cloneHelp',
      });
    }
    if (this.workspace()?.projects.length) {
      choices.push({
        kind: 'existing',
        icon: 'folder',
        title: 'cloud.workspace.setup.project.existing',
        help: 'cloud.workspace.setup.project.existingHelp',
      });
    }
    return choices;
  });
  protected readonly lead = computed(() => this.sources()[0]);
  protected readonly rest = computed(() => this.sources().slice(1));
}
