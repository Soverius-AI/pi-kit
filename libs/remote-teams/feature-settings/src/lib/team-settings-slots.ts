import { Directive, TemplateRef, inject } from '@angular/core';

export type TeamSettingsTab = { $implicit: boolean };

@Directive({ selector: 'ng-template[pkTeamWorkspaceCredentials]' })
export class TeamWorkspaceCredentialsSlot {
  readonly template = inject<TemplateRef<void>>(TemplateRef);
}

@Directive({ selector: 'ng-template[pkTeamRunners]' })
export class TeamRunnersSlot {
  readonly template = inject<TemplateRef<TeamSettingsTab>>(TemplateRef);

  static ngTemplateContextGuard(_slot: TeamRunnersSlot, _context: unknown): _context is TeamSettingsTab {
    return true;
  }
}

@Directive({ selector: 'ng-template[pkTeamUsage]' })
export class TeamUsageSlot {
  readonly template = inject<TemplateRef<TeamSettingsTab>>(TemplateRef);

  static ngTemplateContextGuard(_slot: TeamUsageSlot, _context: unknown): _context is TeamSettingsTab {
    return true;
  }
}
