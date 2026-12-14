import { Component, input, output } from '@angular/core';
import type { RemoteWorkspaceReceipt } from '@pi-kit/remote-protocol';
import { TranslocoPipe } from '@pi-kit/i18n';
import { CloudDialog } from '@pi-kit/remote-ui';
import { NewWorkspaceSessionForm } from './new-workspace-session-form';

@Component({
  selector: 'pk-new-workspace-session',
  imports: [CloudDialog, TranslocoPipe, NewWorkspaceSessionForm],
  template: `
    <pk-cloud-dialog
      [heading]="'cloud.workspace.sessions.new' | transloco"
      [closeLabel]="'cloud.common.close' | transloco"
      [description]="'cloud.workspace.newSession.help' | transloco: { computer: hostName() }"
      [busy]="form.busy()"
      (dismissed)="closed.emit()"
    >
      <pk-new-workspace-session-form
        #form
        [host]="host()"
        [hostName]="hostName()"
        [projects]="projects()"
        [agents]="agents()"
        [initialProject]="initialProject()"
        [canAddProject]="canAddProject()"
        [canConfigure]="canConfigure()"
        (addProject)="addProject.emit()"
        (configure)="configure.emit()"
        (closed)="closed.emit()"
        (created)="created.emit($event)"
      />
    </pk-cloud-dialog>
  `,
})
export class NewWorkspaceSession {
  readonly host = input.required<string>();
  readonly hostName = input.required<string>();
  readonly projects = input.required<readonly string[]>();
  readonly initialProject = input('');
  readonly agents = input<readonly { id: string; name: string }[]>([]);
  readonly canAddProject = input(false);
  readonly canConfigure = input(false);
  readonly addProject = output();
  readonly configure = output();
  readonly closed = output();
  readonly created = output<RemoteWorkspaceReceipt>();
}
