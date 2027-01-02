import { CdkTrapFocus } from '@angular/cdk/a11y';
import { NgTemplateOutlet } from '@angular/common';
import { isLocalExecution } from '@pi-kit/api';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  TemplateRef,
  afterRenderEffect,
  contentChild,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { foundLines } from '@pi-kit/ui';
import { UiStore } from '@pi-kit/data-access';
import { PkIcon, PkLogo } from '@pi-kit/design-system';
import { GetModel, KeyWorkflow } from '@pi-kit/settings/api';
import { OnboardingStore } from '@pi-kit/onboarding/data';

/**
 * The first-run flow, one centred column: "Connect a model" (the ways to get one, or the model pi already answers with, named, with "Change"), then
 * "Choose a folder", which opens the ordinary chat. Connecting a model is its own screen, never part of the chat. Desktop supplies the optional Cloud form lazily.
 */
@Component({
  selector: 'pk-onboarding',
  imports: [CdkTrapFocus, NgTemplateOutlet, GetModel, KeyWorkflow, PkLogo, TranslocoPipe, PkIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './onboarding-window.html',
})
export class OnboardingWindow {
  protected readonly i18n = inject(Language);
  readonly ob = inject(OnboardingStore);
  protected readonly cloudPanel = contentChild(TemplateRef);
  protected readonly ui = inject(UiStore);
  private readonly model = viewChild(GetModel);
  private readonly keys = viewChild(KeyWorkflow);
  private readonly root = viewChild<ElementRef<HTMLElement>>('root');
  protected readonly found = computed(() => {
    const info = this.ob.info();
    return info ? foundLines(this.i18n.t, info) : [];
  });
  protected readonly hasPicker = isLocalExecution() && typeof window !== 'undefined' && !!window.piKit?.showOpenDialog;
  protected readonly canLinkCloud = computed(
    () =>
      isLocalExecution() &&
      typeof window !== 'undefined' &&
      typeof window.piKit?.getCloudLink === 'function' &&
      typeof window.piKit?.connectCloudLink === 'function' &&
      !!this.cloudPanel(),
  );
  /** The success screen's "Open pi-kit Cloud": the desktop opens the linked Cloud in its separate Cloud session. */
  protected readonly canOpenCloud =
    isLocalExecution() && typeof window !== 'undefined' && typeof window.piKit?.openCloudWorkspace === 'function';
  private readonly pathInput = viewChild<ElementRef<HTMLInputElement>>('pathInput');
  /** "Connect another provider" under the named model: the ways to get a model, shown again. */
  protected readonly addingProvider = signal(false);
  /** "Change" beside the named model: the picker of every model pi has. */
  protected readonly changingModel = signal(false);
  protected readonly manualPath = signal(false);

  constructor() {
    // The setup trap surrounds both windows. While the key dialog owns focus,
    // take the underlying card out of the tab order and accessibility tree.
    afterRenderEffect((onCleanup) => {
      const card = this.root()?.nativeElement;
      if (!card || !this.keys()?.dialogOpen()) return;
      card.inert = true;
      onCleanup(() => {
        card.inert = false;
        this.model()?.focusKeyTrigger();
      });
    });
    effect(() => {
      if (this.manualPath()) this.pathInput()?.nativeElement.focus();
    });
    effect(() => {
      const root = this.root()?.nativeElement;
      // Each change of screen starts with the optional controls collapsed.
      this.ob.card();
      this.addingProvider.set(false);
      this.changingModel.set(false);
      this.manualPath.set(false);
      if (!root) return;
      // A long panel may have scrolled the previous screen out of view.
      queueMicrotask(() => {
        root.parentElement?.scrollTo?.(0, 0);
        root.focus({ preventScroll: true });
      });
    });
  }
}
