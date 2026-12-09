import { Component, OnDestroy, OnInit, input, output } from '@angular/core';
import { PkNotice } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';
import type { RemoteSkillInstall } from '@pi-kit/remote-protocol';
import { CloudTextPipe } from '@pi-kit/remote-ui';
import { ComputerSkillSetup } from '@pi-kit/remote-workspace/data';

@Component({
  selector: 'pk-computer-skills',
  imports: [PkNotice, TranslocoPipe, CloudTextPipe],
  templateUrl: './computer-skills.html',
  styles: `
    :host {
      display: grid;
      gap: 1rem;
    }
    ul {
      display: grid;
      gap: 0.45rem;
    }
    .skill-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem 0.75rem;
      overflow-wrap: anywhere;
    }
    .skill-row + .skill-row {
      padding-top: 0.45rem;
      border-top: 1px solid var(--pk-hair);
    }
    .skill-row small {
      color: var(--pk-muted);
    }
    .skill-preview {
      max-height: 16rem;
      padding: 0.8rem;
      overflow: auto;
      border-radius: 8px;
      background: var(--color-base-200);
      white-space: pre-wrap;
    }
    .skill-results {
      max-height: 19rem;
      overflow: auto;
    }
  `,
})
export class ComputerSkills implements OnInit, OnDestroy {
  readonly host = input.required<string>();
  readonly hostName = input.required<string>();
  readonly requiredSkills = input<readonly string[]>([]);
  readonly requireSkill = output<RemoteSkillInstall>();

  protected readonly setup = ComputerSkillSetup.on(this.host);

  ngOnInit(): void {
    void this.setup.read();
  }

  ngOnDestroy(): void {
    this.setup.stop();
  }

  protected search(event: SubmitEvent): void {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    void this.setup.search(String(new FormData(event.currentTarget).get('query') ?? ''));
  }
}
