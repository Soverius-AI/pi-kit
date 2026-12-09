import { DestroyRef, Directive, computed, inject, signal } from '@angular/core';
import { CloudPlatform } from '@pi-kit/remote-platform';

@Directive({ selector: '[pkCloudCompactLayout]', host: { '[class.compact-layout]': 'compact()' } })
export class CloudCompactLayout {
  private readonly native = inject(CloudPlatform).native;
  private readonly narrowViewport = matchMedia('(max-width: 740px)');
  private readonly narrow = signal(this.narrowViewport.matches);
  readonly compact = computed(() => this.native || this.narrow());

  constructor() {
    const updateViewport = (event: MediaQueryListEvent) => this.narrow.set(event.matches);
    this.narrowViewport.addEventListener('change', updateViewport);
    inject(DestroyRef).onDestroy(() => this.narrowViewport.removeEventListener('change', updateViewport));
  }
}
