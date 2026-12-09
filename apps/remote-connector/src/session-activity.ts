import {
  REMOTE_ACTIVITY_LIMIT,
  type RemoteActivityDays,
  type RemoteHostResult,
  type RemoteSessionActivity,
} from '@pi-kit/remote-protocol';
import { basename } from 'node:path';
import { BackendClient } from './backend-client';
import { ActivityThreadsSchema } from './backend-schemas';
import { ConnectorLog } from './connector-log';

export class SessionActivity {
  static readonly dayMs = 86_400_000;
  static readonly projectLength = 100;
  static readonly titleLength = 120;
  static readonly summaryLength = 240;
  private readonly log = new ConnectorLog('session activity');

  constructor(private readonly backend: BackendClient) {}

  private static latest(session: RemoteSessionActivity): number {
    return Math.max(session.updatedAt, session.outcome?.at ?? 0);
  }

  async read(days: RemoteActivityDays): Promise<RemoteHostResult> {
    const cutoff = Date.now() - days * SessionActivity.dayMs;
    try {
      const threads = await this.backend.threads(
        ActivityThreadsSchema,
        AbortSignal.timeout(BackendClient.commandTimeoutMs),
      );
      const sessions: RemoteSessionActivity[] = [];
      for (const { id, cwd, title, updatedAt, state } of threads) {
        const outcome = state.outcome && state.outcome.at >= cutoff ? state.outcome : undefined;
        if (updatedAt < cutoff && !outcome && state.activity === 'idle') continue;
        sessions.push({
          id,
          project: (basename(cwd) || 'Unnamed project').slice(0, SessionActivity.projectLength),
          title: (title?.trim() || 'Untitled thread').slice(0, SessionActivity.titleLength),
          updatedAt,
          activity: state.activity,
          lastRun: state.lastRun,
          summary: state.summary?.trim().slice(0, SessionActivity.summaryLength) || undefined,
          outcome,
        });
      }
      sessions.sort((a, b) => SessionActivity.latest(b) - SessionActivity.latest(a) || a.id.localeCompare(b.id));
      return {
        status: 'sessionActivity',
        report: {
          status: 'ready',
          sessions: sessions.slice(0, REMOTE_ACTIVITY_LIMIT),
          truncated: sessions.length > REMOTE_ACTIVITY_LIMIT,
        },
      };
    } catch (error) {
      this.log.problem(error);
      return { status: 'rejected', message: 'Session activity is unavailable on the host.' };
    }
  }
}
