import {
  DestroyRef,
  Directive,
  Injectable,
  TemplateRef,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';

export type CloudHeaderPart = 'details' | 'actions';

@Injectable({ providedIn: 'root' })
export class CloudHeader {
  private readonly parts = {
    details: signal<TemplateRef<unknown> | null>(null),
    actions: signal<TemplateRef<unknown> | null>(null),
  };
  readonly details = this.parts.details.asReadonly();
  readonly actions = this.parts.actions.asReadonly();

  show(part: CloudHeaderPart, template: TemplateRef<unknown>): void {
    this.parts[part].set(template);
  }

  hide(template: TemplateRef<unknown>): void {
    for (const part of Object.values(this.parts)) if (part() === template) part.set(null);
  }
}

@Directive({ selector: 'ng-template[pkCloudHeader]' })
export class CloudHeaderPartTemplate {
  readonly pkCloudHeader = input.required<CloudHeaderPart>();

  constructor() {
    const header = inject(CloudHeader);
    const template = inject<TemplateRef<unknown>>(TemplateRef);
    effect(() => {
      const part = this.pkCloudHeader();
      untracked(() => {
        header.hide(template);
        header.show(part, template);
      });
    });
    inject(DestroyRef).onDestroy(() => header.hide(template));
  }
}
