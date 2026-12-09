import { OwnerRecovery, OwnerRecoverySchema } from '../teams/owner-recovery';
import type { CloudConfig } from './cloud-config';

export class RecoverOwnerCommand {
  constructor(
    private readonly config: CloudConfig,
    private readonly args: readonly string[],
  ) {}

  async run(): Promise<void> {
    const request = OwnerRecoverySchema.safeParse({
      team: this.option('--team'),
      expectedOwner: this.option('--expected-owner'),
      subject: this.option('--new-owner'),
      operator: this.option('--operator'),
    });
    if (!request.success)
      throw new Error('Pass --team, --expected-owner, --new-owner and --operator with valid values.');
    const outcome = await OwnerRecovery.run(this.config.migrationDatabase, this.config.issuer, request.data);
    const messages: Record<typeof outcome, string> = {
      transfer: 'Team ownership recovered and recorded in the team audit.',
      unchanged: 'This recovery was already applied; nothing changed.',
      'not-member': 'The new owner must already be a member of the team. Nothing changed.',
      'same-person': 'Choose a different new owner. Nothing changed.',
      conflict: 'The team has a different owner than expected. Nothing changed.',
      forbidden: 'Recovery was refused. Nothing changed.',
    };
    if (outcome !== 'transfer' && outcome !== 'unchanged') throw new Error(messages[outcome]);
    console.log(messages[outcome]);
  }

  private option(name: string): string | undefined {
    const index = this.args.indexOf(name);
    return index < 0 ? undefined : this.args[index + 1];
  }
}
