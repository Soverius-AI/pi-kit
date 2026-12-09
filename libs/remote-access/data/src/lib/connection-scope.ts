import { effect, inject, untracked } from '@angular/core';
import { RemoteAccessStore } from './remote-access.store';

export class ConnectionScope {
  static onLeave(leave: () => void): void {
    const access = inject(RemoteAccessStore);
    let seen = access.connection();
    effect(() => {
      const connection = access.connection();
      if (connection === seen) return;
      const left = seen;
      seen = connection;
      if (left) untracked(leave);
    });
  }
}
