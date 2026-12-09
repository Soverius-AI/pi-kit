import { ApplicationInitStatus, Injectable, Injector, effect, inject } from '@angular/core';
import { Language } from '@pi-kit/i18n';
import { CloudPlatform } from '@pi-kit/remote-platform';

@Injectable({ providedIn: 'root' })
export class NativeShellTexts {
  private readonly language = inject(Language);
  private readonly platform = inject(CloudPlatform);
  private readonly initialized = inject(ApplicationInitStatus);
  private readonly injector = inject(Injector);

  start(): void {
    if (!this.platform.native) return;
    void this.initialized.donePromise.then(
      () => effect(() => this.send(), { injector: this.injector }),
      () => undefined,
    );
  }

  private send(): void {
    void this.platform
      .setNativeTexts({
        appLockTitle: this.language.t('cloud.access.nativeShell.appLockTitle'),
        appLockUnlock: this.language.t('cloud.access.nativeShell.appLockUnlock'),
        appLockPrompt: this.language.t('cloud.access.nativeShell.appLockPrompt'),
        appLockEnable: this.language.t('cloud.access.nativeShell.appLockEnable'),
        appLockDisable: this.language.t('cloud.access.nativeShell.appLockDisable'),
        appLockTryAgain: this.language.t('cloud.access.nativeShell.appLockTryAgain'),
        workbenchClose: this.language.t('cloud.access.nativeShell.workbenchClose'),
        workbenchLoading: this.language.t('cloud.access.nativeShell.workbenchLoading'),
        workbenchErrorTitle: this.language.t('cloud.access.nativeShell.workbenchErrorTitle'),
        workbenchErrorMessage: this.language.t('cloud.access.nativeShell.workbenchErrorMessage'),
        workbenchErrorCertificate: this.language.t('cloud.access.nativeShell.workbenchErrorCertificate'),
        workbenchBack: this.language.t('cloud.access.nativeShell.workbenchBack'),
      })
      .catch(() => undefined);
  }
}
