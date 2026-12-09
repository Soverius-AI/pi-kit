import { patchState, signalStore, withHooks, withMethods, withState } from '@ngrx/signals';

export class RunnersPolicy {
  static readonly refreshMs = 4000;
}

export const RunnersRefreshStore = signalStore(
  withState({ beat: 0 }),
  withMethods((store) => {
    let timer: ReturnType<typeof setInterval> | undefined;
    return {
      follow(active: boolean): void {
        clearInterval(timer);
        timer = active
          ? setInterval(() => patchState(store, { beat: store.beat() + 1 }), RunnersPolicy.refreshMs)
          : undefined;
      },
    };
  }),
  withHooks({ onDestroy: (store) => store.follow(false) }),
);
