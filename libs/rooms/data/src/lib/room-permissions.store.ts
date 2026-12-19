import { Injectable, signal } from '@angular/core';
import { roomPermissionsList, roomPermissionsChange, roomPermissionsPreview, unwrap } from '@pi-kit/api';
import type { RoomPermissionChange, RoomPermissions, RoomOperation, RoomOperationPreview } from '@pi-kit/protocol';
import { RoomPanelState } from './room-panel-state';

@Injectable()
export class RoomPermissionsStore {
  readonly preview = signal<RoomOperationPreview | undefined>(undefined);
  readonly panel = new RoomPanelState<RoomPermissions>((options) => unwrap(roomPermissionsList(options)), 30000, {
    reset: () => this.preview.set(undefined),
  });

  constructor() {
    this.panel.visible.set(true);
  }

  review(read: RoomOperation): Promise<boolean> {
    this.preview.set(undefined);
    return this.panel.mutate(
      (options) => unwrap(roomPermissionsPreview({ ...options, body: read })),
      (preview) => this.preview.set(preview),
    );
  }

  change(read: RoomOperation, action: RoomPermissionChange['action'], reviewed?: string): Promise<boolean> {
    return this.panel.mutate(
      (options) =>
        unwrap(
          roomPermissionsChange({
            ...options,
            body: { read, action, reviewed },
          }),
        ),
      (status) => this.panel.status.set(status),
    );
  }
}
