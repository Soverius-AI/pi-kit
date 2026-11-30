import { InjectionToken, type Signal, type Type } from '@angular/core';
import type { PkIconName } from '@pi-kit/design-system';

export interface ArtifactView {
  id: string;
  label: string;
  icon?: PkIconName;
  visible: Signal<boolean>;
  load: () => Promise<Type<unknown>>;
}

export const ARTIFACT_VIEWS = new InjectionToken<readonly ArtifactView[]>('ARTIFACT_VIEWS');
