import { CloudHttp, CloudRequestError } from '@pi-kit/remote-cloud-http';
import { SessionArchiveListing, SessionArchiveSnapshot } from '@pi-kit/remote-protocol';
import type { z } from 'zod';

export type SessionArchive = z.infer<typeof SessionArchiveListing>;
export type ArchivedSession = SessionArchive['sessions'][number];

export class CloudSessionArchiveApi {
  async list(team: string, signal: AbortSignal): Promise<SessionArchive> {
    return SessionArchiveListing.parse(await this.http(team).json('', { signal }, this.problem));
  }

  async record(team: string, enabled: boolean, signal: AbortSignal): Promise<void> {
    await this.http(team).json('', { method: 'PUT', body: { enabled }, signal }, this.problem);
  }

  async session(team: string, entry: ArchivedSession, signal: AbortSignal): Promise<SessionArchiveSnapshot> {
    return SessionArchiveSnapshot.parse(await this.http(team).json(this.path(entry), { signal }, this.problem));
  }

  async erase(team: string, target: ArchivedSession | 'all', signal: AbortSignal): Promise<void> {
    await this.http(team).json(
      target === 'all' ? '' : this.path(target),
      { method: 'DELETE', signal },
      (response) => new CloudRequestError(response.status, { key: 'cloud.teams.archive.deleteFailed' }),
    );
  }

  private path(entry: ArchivedSession): string {
    return `/${encodeURIComponent(entry.host)}/${encodeURIComponent(entry.thread)}`;
  }

  private http(team: string): CloudHttp {
    return CloudHttp.team(team, '/session-archive');
  }

  private problem(response: Response): CloudRequestError {
    return new CloudRequestError(response.status, { key: 'cloud.teams.archive.loadFailed' });
  }
}
