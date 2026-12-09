import { Component, computed, input, output, signal } from '@angular/core';
import { PkChoice, PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteWorkspaceSetup } from '@pi-kit/remote-protocol';
import { WorkspaceCheckoutForm } from '@pi-kit/remote-workspace/feature-setup';

@Component({
  selector: 'pk-computer-project',
  imports: [PkChoice, PkIcon, TranslocoPipe, WorkspaceCheckoutForm],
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
    @if (!canClone() && !canCreateEmpty()) {
      <p>{{ 'cloud.workspace.setup.project.unavailable' | transloco }}</p>
    } @else if (source(); as kind) {
      <section class="pk-wizard-box">
        <pk-workspace-checkout-form
          [host]="host()"
          [hostName]="hostName()"
          [projects]="setup?.cloneProjects ?? []"
          [readyProjects]="setup?.projects ?? []"
          [addProject]="kind === 'empty' || !setup?.cloneProjects?.length"
          [canCreateEmpty]="canCreateEmpty()"
          [source]="kind"
          [embedded]="true"
          (closed)="source.set(null)"
          (completed)="completed.emit($event)"
        />
      </section>
    } @else {
      <div class="pk-choices" role="group" [attr.aria-label]="'cloud.workspace.setup.project.choices' | transloco">
        @if (canClone()) {
          <button pkChoice (click)="source.set('repository')">
            <ng-container tile><pk-icon name="git-branch" /></ng-container>
            <ng-container t>{{ 'cloud.workspace.setup.project.clone' | transloco }}</ng-container>
            <ng-container d>{{ 'cloud.workspace.setup.project.cloneHelp' | transloco }}</ng-container>
          </button>
        }
        @if (canCreateEmpty()) {
          <button pkChoice (click)="source.set('empty')">
            <ng-container tile><pk-icon name="folder-plus" /></ng-container>
            <ng-container t>{{ 'cloud.workspace.setup.project.empty' | transloco }}</ng-container>
            <ng-container d>{{ 'cloud.workspace.setup.project.emptyHelp' | transloco }}</ng-container>
          </button>
        }
      </div>
    }
  `,
})
export class ComputerProject {
  readonly host = input.required<string>();
  readonly hostName = input.required<string>();
  readonly workspace = input<RemoteWorkspaceSetup>();
  readonly completed = output<string>();
  protected readonly source = signal<'repository' | 'empty' | null>(null);
  protected readonly canClone = computed(() => {
    const setup = this.workspace();
    return !!setup?.cloneProjects && (setup.cloneProjects.length > 0 || !!setup.canAddProjects);
  });
  protected readonly canCreateEmpty = computed(() => {
    const setup = this.workspace();
    return !!setup?.cloneProjects && !!setup.canAddProjects && !!setup.canCreateEmptyProjects;
  });
}
