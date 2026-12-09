import { effect, inject, untracked } from '@angular/core';
import { signalStore, withHooks } from '@ngrx/signals';
import { AccessPolicy } from './access/access-state';
import { withAccessSession } from './access/with-access-session';
import { withMobileAccess } from './access/with-mobile-access';
import { CloudLanguage } from './cloud-language';

export type { RemoteConnection, RemoteMobileConnection } from './access/access-state';

export const RemoteAccessStore = signalStore(
  { providedIn: 'root' },
  withAccessSession(),
  withMobileAccess(),
  withHooks((store) => {
    const language = inject(CloudLanguage);
    let mobile = false;
    return {
      onInit(): void {
        effect(() => {
          const mode = store.connection()?.mode;
          if (mode === 'browser' || mode === 'mobile') language.report();
        });
        effect((onCleanup) => {
          const connection = store.connection();
          if (connection?.mode !== 'mobile') return;
          untracked(() => void store._renew(connection));
          const timer = setInterval(() => void store._renew(connection), AccessPolicy.renewalCheckMs);
          onCleanup(() => clearInterval(timer));
        });
        effect(() => {
          const connection = store.connection();
          const expired = store.expired();
          if (connection) mobile = connection.mode === 'mobile';
          else if (mobile && expired) untracked(() => store._forgetMobile());
          if (!connection) mobile = false;
        });
      },
      onDestroy: () => store.terminate(),
    };
  }),
);
export type RemoteAccessStoreType = InstanceType<typeof RemoteAccessStore>;
