import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { CloudDatabase, type CloudTransaction } from '../database/cloud-database';
import { workspaceGitCredentials } from './git-credentials.schema';

export type CredentialBinding = { repository: string; origin: string };
export type SealedCredential = CredentialBinding & { encrypted: string };

@Injectable()
export class GitCredentialRepository {
  constructor(@Inject(CloudDatabase) private readonly database: CloudDatabase) {}

  list(team: string): Promise<CredentialBinding[]> {
    return this.database.query((db) =>
      db
        .select({ repository: workspaceGitCredentials.repository, origin: workspaceGitCredentials.origin })
        .from(workspaceGitCredentials)
        .where(eq(workspaceGitCredentials.teamId, team))
        .orderBy(workspaceGitCredentials.repository),
    );
  }

  async find(team: string, binding: CredentialBinding): Promise<string | undefined> {
    const [row] = await this.database.query((db) =>
      db
        .select({ encrypted: workspaceGitCredentials.encrypted })
        .from(workspaceGitCredentials)
        .where(
          and(
            eq(workspaceGitCredentials.teamId, team),
            eq(workspaceGitCredentials.repository, binding.repository),
            eq(workspaceGitCredentials.origin, binding.origin),
          ),
        ),
    );
    return row?.encrypted;
  }

  async save(tx: CloudTransaction, team: string, binding: SealedCredential): Promise<void> {
    await tx
      .insert(workspaceGitCredentials)
      .values({ teamId: team, ...binding })
      .onConflictDoUpdate({
        target: [workspaceGitCredentials.teamId, workspaceGitCredentials.repository],
        set: { origin: binding.origin, encrypted: binding.encrypted },
      });
  }

  async remove(tx: CloudTransaction, team: string, repository: string): Promise<boolean> {
    const [removed] = await tx
      .delete(workspaceGitCredentials)
      .where(and(eq(workspaceGitCredentials.teamId, team), eq(workspaceGitCredentials.repository, repository)))
      .returning({ repository: workspaceGitCredentials.repository });
    return !!removed;
  }

  async rewrap(tx: CloudTransaction, team: string, wrap: (binding: SealedCredential) => string): Promise<number> {
    const rows = await tx
      .select({
        repository: workspaceGitCredentials.repository,
        origin: workspaceGitCredentials.origin,
        encrypted: workspaceGitCredentials.encrypted,
      })
      .from(workspaceGitCredentials)
      .where(eq(workspaceGitCredentials.teamId, team))
      .orderBy(workspaceGitCredentials.repository)
      .for('update');
    let updated = 0;
    for (const binding of rows) {
      const encrypted = wrap(binding);
      if (binding.encrypted === encrypted) continue;
      await tx
        .update(workspaceGitCredentials)
        .set({ encrypted })
        .where(
          and(eq(workspaceGitCredentials.teamId, team), eq(workspaceGitCredentials.repository, binding.repository)),
        );
      updated++;
    }
    return updated;
  }
}
