import { Component, computed, input, output, signal } from '@angular/core';
import { PkChoice, PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteWorkspaceSetup } from '@pi-kit/remote-protocol';
import { CloudDialog } from '@pi-kit/remote-ui';
import { WorkspaceCheckoutForm } from '@pi-kit/remote-workspace/feature-setup';

@Component({
  selector: 'pk-computer-project',
  imports: [CloudDialog, PkChoice, PkIcon, TranslocoPipe, WorkspaceCheckoutForm],
  host: { style: 'display: grid; gap: 1rem' },
  template: `
    @let setup = workspace();
    @if (setup?.projects?.length) {
      <p role="status" data-testid="ready-projects">
        {{ 'cloud.workspace.setup.project.ready' | transloco: { projects: setup?.projects.join(', ') } }}
      </p>
    }
    @if (setup?.cloningProject; as cloning) {
      <p role="status">{{ 'cloud.workspace.checkout.cloningInto' | transloco: { project: cloning } }}</p>
    }
    @if (!canClone() && !canCreateEmpty() && !setup?.projects?.length) {
      <p>{{ 'cloud.workspace.setup.project.unavailable' | transloco }}</p>
    } @else {
      <div class="pk-choices" role="group" [attr.aria-label]="'cloud.workspace.setup.project.choices' | transloco">
        @if (canCreateEmpty()) {
          <button pkChoice data-testid="project-source-empty" (click)="source.set('empty')">
            <ng-container tile><pk-icon name="folder-plus" /></ng-container>
            <ng-container t>{{ 'cloud.workspace.setup.project.empty' | transloco }}</ng-container>
            <ng-container d>{{ 'cloud.workspace.setup.project.emptyHelp' | transloco }}</ng-container>
          </button>
        }
        @if (canClone()) {
          <button pkChoice data-testid="project-source-repository" (click)="source.set('repository')">
            <ng-container tile><pk-icon name="git-branch" /></ng-container>
            <ng-container t>{{ 'cloud.workspace.setup.project.clone' | transloco }}</ng-container>
            <ng-container d>{{ 'cloud.workspace.setup.project.cloneHelp' | transloco }}</ng-container>
          </button>
        }
        <!-- Only folders already approved for Cloud on the computer; this never widens what Cloud may open. -->
        @if (setup?.projects?.length) {
          <button pkChoice data-testid="project-source-existing" (click)="source.set('existing')">
            <ng-container tile><pk-icon name="folder" /></ng-container>
            <ng-container t>{{ 'cloud.workspace.setup.project.existing' | transloco }}</ng-container>
            <ng-container d>{{ 'cloud.workspace.setup.project.existingHelp' | transloco }}</ng-container>
          </button>
        }
      </div>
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
  protected readonly source = signal<'repository' | 'empty' | 'existing' | null>(null);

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
}
