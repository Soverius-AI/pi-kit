import { Component, input, output } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudDialog } from '@pi-kit/remote-ui';
import { WorkspaceCheckoutForm } from './workspace-checkout-form';

@Component({
  selector: 'pk-workspace-checkout',
  imports: [CloudDialog, TranslocoPipe, WorkspaceCheckoutForm],
  template: `
    <pk-cloud-dialog
      [heading]="
        (addProject() && !form.addedProject()
          ? 'cloud.workspace.checkout.addProject'
          : 'cloud.workspace.checkout.clone'
        ) | transloco
      "
      [closeLabel]="'cloud.common.close' | transloco"
      [description]="
        (addProject() && !form.addedProject()
          ? 'cloud.workspace.checkout.nameOn'
          : 'cloud.workspace.checkout.prepareOn'
        ) | transloco: { computer: hostName() }
      "
      [busy]="form.submitting()"
      (dismissed)="closed.emit()"
    >
      <pk-workspace-checkout-form
        #form
        [host]="host()"
        [hostName]="hostName()"
        [projects]="projects()"
        [readyProjects]="readyProjects()"
        [addProject]="addProject()"
        [canCreateEmpty]="canCreateEmpty()"
        (closed)="closed.emit()"
        (startSession)="startSession.emit($event)"
      />
    </pk-cloud-dialog>
  `,
})
export class WorkspaceCheckout {
  readonly host = input.required<string>();
  readonly hostName = input.required<string>();
  readonly projects = input.required<readonly string[]>();
  readonly readyProjects = input.required<readonly string[]>();
  readonly addProject = input(false);
  readonly canCreateEmpty = input(false);
  readonly closed = output();
  readonly startSession = output<string>();
}
