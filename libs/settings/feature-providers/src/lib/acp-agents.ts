import { CdkTrapFocus } from '@angular/cdk/a11y';
import {
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  signal,
  afterRenderEffect,
  viewChild,
  ElementRef,
} from '@angular/core';
import { form, FormField, required, maxLength } from '@angular/forms/signals';
import { TranslocoPipe } from '@pi-kit/i18n';
import { AcpProvidersStore } from '@pi-kit/data-access';
import { PkChoice, PkEmptyState, PkIcon, PkItem, PkTip } from '@pi-kit/design-system';
import { CustomAcpConfigSchema } from '@pi-kit/protocol';
import { markLogo } from '@pi-kit/ui';

@Component({
  selector: 'pk-acp-agents',
  imports: [CdkTrapFocus, PkChoice, PkEmptyState, FormField, PkItem, PkIcon, PkTip, TranslocoPipe],
  templateUrl: './acp-agents.html',
  styleUrls: ['./provider-logo.css', './acp-agents.css'],
})
export class AcpAgents {
  readonly openChooser = input(false);
  protected readonly view = linkedSignal<'list' | 'choose' | 'custom'>(() => (this.openChooser() ? 'choose' : 'list'));
  protected readonly acp = inject(AcpProvidersStore);
  protected readonly added = computed(() => this.acp.providers().filter((provider) => provider.shown));
  protected readonly markLogo = markLogo;

  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');
  private readonly customTile = viewChild('customTile', { read: ElementRef<HTMLButtonElement> });
  private readonly addButton = viewChild<ElementRef<HTMLButtonElement>>('addButton');

  constructor() {
    // Switching steps removes the focused control. The first add also replaces
    // the empty-state button with the header button before the focus trap closes.
    let previous = this.view();
    afterRenderEffect(() => {
      const current = this.view();
      if (current === 'custom') this.nameInput()?.nativeElement.focus();
      else if (current === 'choose' && previous === 'custom') this.customTile()?.nativeElement.focus();
      else if (current === 'list' && previous !== 'list') this.addButton()?.nativeElement.focus();
      previous = current;
    });
  }

  protected close(): void {
    if (!this.savingAgent()) this.view.set('list');
  }

  protected choose(id: string, installed: boolean): void {
    this.acp.addBuiltIn(id);
    this.setup.set(installed ? undefined : id);
    this.view.set('list');
  }

  protected readonly savingAgent = signal(false);
  protected readonly agentError = signal(false);
  protected readonly canBrowse = typeof window !== 'undefined' && !!window.piKit?.pickAcpExecutable;
  private readonly config = signal({ name: '', executable: '', args: '' });
  protected readonly agentForm = form(this.config, (f) => {
    required(f.name);
    maxLength(f.name, 64);
    required(f.executable);
  });
  protected readonly agentConfig = computed(() => {
    const input = this.config();
    return CustomAcpConfigSchema.safeParse({ ...input, args: input.args.split(/\r?\n/).filter(Boolean) }).data;
  });
  protected startAgent(): void {
    this.config.set({ name: '', executable: '', args: '' });
    this.setup.set(undefined);
    this.agentError.set(false);
    this.view.set('custom');
  }
  protected async browseAgent(): Promise<void> {
    const executable = await window.piKit?.pickAcpExecutable?.();
    if (executable) this.config.update((config) => ({ ...config, executable }));
  }
  protected async saveAgent(): Promise<void> {
    const config = this.agentConfig();
    if (!config || this.savingAgent()) return;
    this.agentError.set(false);
    this.savingAgent.set(true);
    try {
      if (await this.acp.add(config)) this.view.set('list');
    } catch {
      this.agentError.set(true);
    } finally {
      this.savingAgent.set(false);
    }
  }
  protected readonly setup = signal<string | undefined>(undefined);
}
