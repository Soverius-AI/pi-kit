import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import {
  UsageDateRange,
  UsageMeasurementBuilder,
  type LocalUsageBatch,
  type UsageMeasurementLine,
} from '@pi-kit/remote-protocol';
import { z } from 'zod';
import type { MeteredRun } from '../db/event-log.repository';

const assistant = z.object({
  type: z.literal('message'),
  timestamp: z.string(),
  message: z.object({
    role: z.literal('assistant'),
    provider: z.string().optional(),
    model: z.string().optional(),
    usage: z.object({
      input: z.number().optional(),
      output: z.number().optional(),
      cacheRead: z.number().optional(),
      cacheWrite: z.number().optional(),
      cost: z.object({ total: z.number().optional() }).optional(),
    }),
  }),
});

/** The replay log drops usage during compaction. Read each session file once and count only
 * assistant entries written during completed runs on this computer, including tool round trips. */
export async function sessionUsage(runs: MeteredRun[], signal: AbortSignal): Promise<LocalUsageBatch> {
  const charges = new Map<MeteredRun, Partial<UsageMeasurementLine>[]>();
  const stream = createReadStream(runs[0].sessionPath, { signal });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let index = 0;
  try {
    for await (const line of lines) {
      if (!line.includes('"usage"')) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        continue;
      }
      const entry = assistant.safeParse(raw);
      if (!entry.success) continue;
      const time = Date.parse(entry.data.timestamp);
      if (!Number.isFinite(time)) continue;
      while (index + 1 < runs.length && runs[index + 1].startedAt <= time) index++;
      const run = runs[index];
      if (time < run.startedAt || time > run.endedAt) continue;
      const { usage, provider, model } = entry.data.message;
      const rows = charges.get(run) ?? [];
      rows.push({
        provider,
        model,
        input: usage.input,
        output: usage.output,
        cacheRead: usage.cacheRead,
        cacheWrite: usage.cacheWrite,
        cost: usage.cost?.total,
      });
      charges.set(run, rows);
    }
  } finally {
    stream.destroy();
  }
  return [...charges].flatMap(([run, rows]) => {
    const id = z.uuid().safeParse(run.runId.replace(/^(turn|headless)-/, ''));
    return id.success
      ? [
          {
            operationId: id.data,
            day: UsageDateRange.dayAt(run.startedAt),
            measurement: UsageMeasurementBuilder.fromCharges(rows),
          },
        ]
      : [];
  });
}
