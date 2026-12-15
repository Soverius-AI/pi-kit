import * as z from 'zod';

export const USAGE_MAX_LINES = 16;
export const INTERACTIVE_USAGE_WINDOW_MS = 12 * 60 * 60 * 1000;
export const USAGE_MAX_RANGE_DAYS = 366;
export const USAGE_CSV_MAX_ROWS = 50_000;

const tokenCount = z.number().int().min(0).max(1_000_000_000_000);
const modelPart = z.string().regex(/^[A-Za-z0-9][\w.:@/+-]{0,127}$/);

export const UsageMeasurementLineSchema = z
  .object({
    provider: modelPart,
    model: modelPart,
    requests: tokenCount,
    input: tokenCount,
    output: tokenCount,
    cacheRead: tokenCount,
    cacheWrite: tokenCount,
    cost: z.number().finite().min(0).max(1_000_000).optional(),
  })
  .strict();
export type UsageMeasurementLine = z.infer<typeof UsageMeasurementLineSchema>;

export const UsageMeasurementSchema = z
  .object({
    lines: z
      .array(UsageMeasurementLineSchema)
      .max(USAGE_MAX_LINES)
      .refine((lines) => new Set(lines.map((l) => `${l.provider}\0${l.model}`)).size === lines.length, {
        message: 'Each provider and model appears once.',
      }),
  })
  .strict();
export type UsageMeasurement = z.infer<typeof UsageMeasurementSchema>;

export const UsageCostStateSchema = z.enum(['estimated', 'zero', 'unknown']);
export type UsageCostState = z.infer<typeof UsageCostStateSchema>;

export class UsageMeasurementBuilder {
  private static safeIdentifier(value: string | undefined): string {
    const cleaned = (value ?? '').replace(/[^\w.:@/+-]/g, '_').slice(0, 128);
    if (!cleaned) return 'unknown';
    return /^[A-Za-z0-9]/.test(cleaned) ? cleaned : `x${cleaned}`.slice(0, 128);
  }

  private static count(value: number | undefined): number {
    return Number.isFinite(value) && (value ?? 0) > 0 ? Math.min(1_000_000_000_000, Math.round(value ?? 0)) : 0;
  }

  static fromCharges(charges: Iterable<Partial<UsageMeasurementLine>>): UsageMeasurement {
    type Sum = Omit<UsageMeasurementLine, 'cost'> & { cost: number; unpriced: boolean };
    const max = 1_000_000_000_000;
    const byModel = new Map<string, Sum>();
    const add = (provider: string, model: string, part: Omit<Sum, 'provider' | 'model'>) => {
      const id = `${provider}\0${model}`;
      let line = byModel.get(id);
      if (!line) {
        line = {
          provider,
          model,
          requests: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          cost: 0,
          unpriced: false,
        };
        byModel.set(id, line);
      }
      line.requests = Math.min(max, line.requests + part.requests);
      line.input = Math.min(max, line.input + part.input);
      line.output = Math.min(max, line.output + part.output);
      line.cacheRead = Math.min(max, line.cacheRead + part.cacheRead);
      line.cacheWrite = Math.min(max, line.cacheWrite + part.cacheWrite);
      line.cost = Math.min(1_000_000, line.cost + part.cost);
      line.unpriced ||= part.unpriced;
    };
    for (const charge of charges) {
      const part = {
        requests: charge.requests === undefined ? 1 : this.count(charge.requests),
        input: this.count(charge.input),
        output: this.count(charge.output),
        cacheRead: this.count(charge.cacheRead),
        cacheWrite: this.count(charge.cacheWrite),
        cost: Number.isFinite(charge.cost) && (charge.cost ?? 0) > 0 ? (charge.cost ?? 0) : 0,
        unpriced: false,
      };
      part.unpriced = part.cost === 0 && part.input + part.output + part.cacheRead + part.cacheWrite > 0;
      add(this.safeIdentifier(charge.provider), this.safeIdentifier(charge.model), part);
    }
    let lines = [...byModel.values()].sort(
      (a, b) => UsageTokens.total(b) - UsageTokens.total(a) || a.model.localeCompare(b.model),
    );
    if (lines.length > USAGE_MAX_LINES) {
      const kept = lines.filter((l) => !(l.provider === 'other' && l.model === 'other')).slice(0, USAGE_MAX_LINES - 1);
      const rest = lines.filter((l) => !kept.includes(l));
      byModel.clear();
      for (const line of kept) byModel.set(`${line.provider}\0${line.model}`, line);
      for (const line of rest) add('other', 'other', line);
      lines = [...byModel.values()];
    }
    return {
      lines: lines.map(({ cost, unpriced, ...line }) => ({ ...line, ...(!unpriced && cost > 0 ? { cost } : {}) })),
    };
  }

  static classifyCost(line: UsageMeasurementLine): { state: UsageCostState; usd: number | null } {
    const tokens = UsageTokens.total(line);
    if (line.requests === 0 && tokens === 0) return { state: 'zero', usd: null };
    if (line.cost !== undefined && line.cost > 0) return { state: 'estimated', usd: line.cost };
    return { state: 'unknown', usd: null };
  }
}

export const RemoteUsageFrameSchema = z
  .object({
    version: z.literal(1),
    type: z.literal('usage'),
    threadId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    operationId: z.uuid(),
    status: z.enum(['measured', 'unavailable']),
    measurement: UsageMeasurementSchema.optional(),
  })
  .strict()
  .refine((frame) => (frame.status === 'measured') === !!frame.measurement);
export type RemoteUsageFrame = z.infer<typeof RemoteUsageFrameSchema>;

export const UsageSourceSchema = z.enum(['interactive', 'runner', 'local']);
export type UsageSource = z.infer<typeof UsageSourceSchema>;
export const UsageScopeSchema = z.enum(['team', 'mine']);
export type UsageScope = z.infer<typeof UsageScopeSchema>;

const day = z.iso.date().refine((value) => !value.startsWith('0000-'), { message: 'Choose a year of 1 or later.' });
export const LOCAL_USAGE_DAYS = 30;
export const LOCAL_USAGE_BATCH = 16;
/** Only metering data. The authenticated enrollment determines the computer and team. */
export const LocalUsageBatchSchema = z
  .array(
    z.strictObject({
      operationId: z.uuid(),
      day,
      measurement: UsageMeasurementSchema.refine(({ lines }) => lines.length > 0),
    }),
  )
  .min(1)
  .max(LOCAL_USAGE_BATCH);
export type LocalUsageBatch = z.infer<typeof LocalUsageBatchSchema>;

export const UsageQuerySchema = z
  .object({
    scope: UsageScopeSchema.default('mine'),
    from: day,
    to: day,
    project: z.preprocess(
      (value) => (value === '' || value === null ? undefined : value),
      z.string().max(512).optional(),
    ),
    provider: z.preprocess((value) => (value === '' ? undefined : value), modelPart.optional()),
    model: z.preprocess((value) => (value === '' ? undefined : value), modelPart.optional()),
    source: z.preprocess((value) => (value === '' ? undefined : value), UsageSourceSchema.optional()),
  })
  .strict()
  .refine(({ from, to }) => from <= to, { message: 'The start date must not be after the end date.' })
  .refine(({ from, to }) => new UsageDateRange(from, to).length <= USAGE_MAX_RANGE_DAYS, {
    message: 'Choose a range of at most one year.',
  });
export type UsageQuery = z.infer<typeof UsageQuerySchema>;

const counts = {
  requests: z.number().nonnegative(),
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cacheRead: z.number().nonnegative(),
  cacheWrite: z.number().nonnegative(),
};
const UsageCostSummarySchema = z.object({
  estimatedUsd: z.number().nonnegative(),
  estimatedLines: z.number().int().nonnegative(),
  zeroLines: z.number().int().nonnegative(),
  unknownLines: z.number().int().nonnegative(),
});
export const UsageCoverageSchema = z.object({
  operations: z.number().int().nonnegative(),
  measured: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  missing: z.number().int().nonnegative(),
});
export type UsageCoverage = z.infer<typeof UsageCoverageSchema>;

const UsageTotalsSchema = z.object({ ...counts, cost: UsageCostSummarySchema });
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;
export type UsageCounts = Omit<UsageTotals, 'cost'>;

export type UsageSpendKind = 'estimated' | 'partial' | 'unknown' | 'free' | 'unmeasured';

export class UsageSpend {
  constructor(
    private readonly cost: UsageTotals['cost'],
    private readonly coverage?: UsageCoverage,
  ) {}

  get incomplete(): boolean {
    return this.cost.unknownLines > 0 || !!(this.coverage?.pending || this.coverage?.missing);
  }

  get kind(): UsageSpendKind {
    if (this.cost.estimatedLines) return this.incomplete ? 'partial' : 'estimated';
    if (this.incomplete) return 'unknown';
    return this.cost.zeroLines ? 'free' : 'unmeasured';
  }

  get lowerBound(): boolean {
    return this.kind === 'partial' && this.cost.estimatedUsd >= 0.0001;
  }
}

export class UsageTokens {
  static total({ input, output, cacheRead, cacheWrite }: Omit<UsageCounts, 'requests'>): number {
    return input + output + cacheRead + cacheWrite;
  }
}

const timing = z.object({
  samples: z.number().int().nonnegative(),
  medianMs: z.number().nonnegative().nullable(),
  p90Ms: z.number().nonnegative().nullable(),
});

export const RunnerStopCategorySchema = z.enum([
  'succeeded',
  'agent_failed',
  'diff_check_failed',
  'lease_lost',
  'timed_out',
  'cancelled',
  'running',
]);
export type RunnerStopCategory = z.infer<typeof RunnerStopCategorySchema>;
export const RunnerAttemptCoverageSchema = z.enum(['measured', 'pending', 'missing', 'not_reported', 'legacy']);
export type RunnerAttemptCoverage = z.infer<typeof RunnerAttemptCoverageSchema>;

const spend = z.object({
  jobs: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  measuredAttempts: z.number().int().nonnegative(),
  missingAttempts: z.number().int().nonnegative(),
  estimatedUsd: z.number().nonnegative(),
  unknownCostLines: z.number().int().nonnegative(),
});

export const RunnerJobStateSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
export type RunnerJobState = z.infer<typeof RunnerJobStateSchema>;

export const RunnerReliabilitySchema = z.object({
  truncated: z.boolean().optional(),
  jobs: z.number().int().nonnegative(),
  byState: z.record(RunnerJobStateSchema, z.number().int().nonnegative()),
  attempts: z.number().int().nonnegative(),
  retriedJobs: z.number().int().nonnegative(),
  legacyAttempts: z.number().int().nonnegative(),
  stops: z.array(z.object({ category: RunnerStopCategorySchema, attempts: z.number().int().nonnegative() })),
  timing: z.object({ queue: timing, run: timing, review: timing }),
  outcomes: z.object({
    diffValidationPassed: z.number().int().nonnegative(),
    diffValidationFailed: z.number().int().nonnegative(),
    tests: z.literal('unavailable'),
    approved: z.number().int().nonnegative(),
    pullRequestsOpened: z.number().int().nonnegative(),
    merges: z.literal('unavailable'),
  }),
  approved: spend.extend({
    perApprovedJobUsd: z.number().nonnegative().nullable(),
    numeratorComplete: z.boolean(),
  }),
  failedOrCancelled: spend,
  awaitingApproval: spend,
});
export type RunnerReliability = z.infer<typeof RunnerReliabilitySchema>;

export const UsageDaySchema = z.object({ day, coverage: UsageCoverageSchema, ...UsageTotalsSchema.shape });
export type UsageDay = z.infer<typeof UsageDaySchema>;

export const UsagePeriodSchema = z.object({
  from: day,
  to: day,
  coverage: UsageCoverageSchema,
  totals: UsageTotalsSchema,
});
export type UsagePeriod = z.infer<typeof UsagePeriodSchema>;

export class UsageDateRange {
  private static readonly dayMs = 86_400_000;

  constructor(
    readonly from: string,
    readonly to: string,
  ) {}

  static midnight(day: string): number {
    return Date.parse(`${day}T00:00:00Z`);
  }

  static dayAt(time: number): string {
    return new Date(time).toISOString().slice(0, 10);
  }

  static offset(day: string, count: number): string {
    return this.dayAt(this.midnight(day) + count * this.dayMs);
  }

  get length(): number {
    return (UsageDateRange.midnight(this.to) - UsageDateRange.midnight(this.from)) / UsageDateRange.dayMs + 1;
  }

  days(): string[] {
    return Array.from({ length: Math.min(this.length, USAGE_MAX_RANGE_DAYS) }, (_, index) =>
      UsageDateRange.offset(this.from, index),
    );
  }

  previous(): UsageDateRange | undefined {
    const start = UsageDateRange.midnight(this.from) - this.length * UsageDateRange.dayMs;
    if (start < UsageDateRange.midnight('0001-01-01')) return undefined;
    return new UsageDateRange(UsageDateRange.dayAt(start), UsageDateRange.offset(this.from, -1));
  }

  includes(day: string): boolean {
    return day >= this.from && day <= this.to;
  }
}

export const UsageEmailAvailabilitySchema = z.object({ available: z.boolean() });
export type UsageEmailAvailability = z.infer<typeof UsageEmailAvailabilitySchema>;

const UsageModelSchema = z.object({ provider: z.string(), model: z.string() });
export type UsageModel = z.infer<typeof UsageModelSchema>;

export const UsageReportSchema = z.object({
  scope: UsageScopeSchema,
  subject: z.string(),
  from: day,
  to: day,
  generatedAt: z.iso.datetime(),
  coverage: UsageCoverageSchema,
  totals: UsageTotalsSchema,
  bySource: z.array(z.object({ source: UsageSourceSchema, coverage: UsageCoverageSchema, ...UsageTotalsSchema.shape })),
  byModel: z.array(UsageModelSchema.extend(UsageTotalsSchema.shape)),
  byProject: z.array(z.object({ project: z.string(), ...UsageTotalsSchema.shape })),
  byActor: z.array(z.object({ actor: z.string(), coverage: UsageCoverageSchema, ...UsageTotalsSchema.shape })),
  byExecutor: z.array(z.object({ executor: z.string(), coverage: UsageCoverageSchema, ...UsageTotalsSchema.shape })),
  options: z.object({
    projects: z.array(z.string()),
    providers: z.array(z.string()),
    models: z.array(UsageModelSchema),
  }),
  truncated: z.boolean(),
  runners: RunnerReliabilitySchema.nullable(),
  daily: z.array(UsageDaySchema).max(USAGE_MAX_RANGE_DAYS).optional(),
  previous: UsagePeriodSchema.optional(),
});
export type UsageReport = z.infer<typeof UsageReportSchema>;

export const RunnerAttemptFactsSchema = z.object({
  attempt: z.number().int(),
  runner: z.string(),
  state: z.string(),
  claimedAt: z.string().nullable().optional(),
  finishedAt: z.string().nullable().optional(),
  stop: RunnerStopCategorySchema.optional(),
  coverage: RunnerAttemptCoverageSchema.optional(),
  usage: UsageTotalsSchema.nullable().optional(),
});
export const RunnerJobOutcomesSchema = z.object({
  diffValidation: z.enum(['passed', 'failed', 'not_run']),
  tests: z.literal('unavailable'),
  approval: z.object({ at: z.string(), by: z.string() }).nullable(),
  pullRequest: z.string().nullable(),
  merge: z.literal('unavailable'),
  failure: z.object({ code: z.string(), message: z.string() }).optional(),
});

export type RunnerAttemptFacts = z.infer<typeof RunnerAttemptFactsSchema>;
export type RunnerJobOutcomes = z.infer<typeof RunnerJobOutcomesSchema>;
