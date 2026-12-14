import type { OpenThread } from './session-lifecycle';

/** Pi compares used tokens with window - reserve. Apply the thread's percentage only to this
 * session's effective model settings. SDK saves and reloads rebuild them from disk. */
export function applyThreadCompaction({
  session,
  compactionPercent,
}: Pick<OpenThread, 'session' | 'compactionPercent'>): void {
  const model = session.model;
  if (compactionPercent === undefined || !model?.contextWindow) return;
  const reserveTokens = model.contextWindow - Math.floor((model.contextWindow * compactionPercent) / 100);
  if (session.settingsManager.getCompactionReserveTokens(model) === reserveTokens) return;
  session.settingsManager.applyOverrides({
    compaction: { modelOverrides: { [`${model.provider}/${model.id}`]: { reserveTokens } } },
  });
}
