import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  INTERACTIVE_USAGE_WINDOW_MS,
  UsageMeasurementBuilder,
  type UsageMeasurement,
  type LocalUsageBatch,
  UsageDateRange,
} from '@pi-kit/remote-protocol';
import { CloudProblem } from '../app/cloud-problem';
import { CloudDatabase, type CloudReader, type CloudTransaction } from '../database/cloud-database';
import { UsageLedgerRepository } from './usage-ledger.repository';

export type AttemptUsage = {
  jobId: string;
  attempt: number;
  reportStatus: 'measured' | 'unavailable' | null;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  estimatedUsd: number;
  estimatedLines: number;
  zeroLines: number;
  unknownLines: number;
};

export type InteractiveAttribution = {
  teamId: string;
  actor: string;
  hostId: string;
  hostName: string;
  project: string;
  threadId: string;
  operationId: string;
};

@Injectable()
export class UsageLedger {
  static readonly EXECUTOR_MAX_LENGTH = 200;
  static readonly LATE_REPORT_MS = 3_600_000;

  constructor(
    @Inject(UsageLedgerRepository) private readonly operations: UsageLedgerRepository,
    @Inject(CloudDatabase) private readonly database: CloudDatabase,
  ) {}

  async recordLocal(host: { id: string; name: string; teamId: string }, batch: LocalUsageBatch): Promise<void> {
    const measurements = new Map(batch.map((row) => [row.operationId, row.measurement]));
    await this.database.transaction(async (tx) => {
      const inserted = await this.operations.insertLocal(
        tx,
        batch.map((row) => ({
          id: randomUUID(),
          teamId: host.teamId,
          hostId: host.id,
          executor: `host:${host.name}`.slice(0, UsageLedger.EXECUTOR_MAX_LENGTH),
          operationId: row.operationId,
          dispatchedAt: new Date(UsageDateRange.midnight(row.day)),
        })),
      );
      for (const { id, operationId } of inserted) {
        const measurement = operationId && measurements.get(operationId);
        if (measurement) await this.measure(tx, id, measurement);
      }
    });
  }

  async attributeRunnerAttempt(
    tx: CloudTransaction,
    input: { teamId: string; jobId: string; attempt: number; actor: string; executor: string; project: string },
  ): Promise<void> {
    await this.operations.insertRunnerOperation(tx, {
      ...input,
      id: randomUUID(),
      executor: input.executor.slice(0, UsageLedger.EXECUTOR_MAX_LENGTH),
    });
  }

  async measureRunnerAttempt(tx: CloudTransaction, jobId: string, attempt: number, usage: UsageMeasurement) {
    const operation = await this.operations.runnerOperation(tx, jobId, attempt);
    if (operation) await this.measure(tx, operation, usage);
  }

  async releaseRunnerAttempt(tx: CloudTransaction, jobId: string, attempt: number): Promise<void> {
    const operation = await this.operations.runnerOperation(tx, jobId, attempt);
    if (operation) await this.operations.insertReport(tx, operation, 'released');
  }

  async attributeInteractive({ hostName, ...input }: InteractiveAttribution): Promise<void> {
    await this.operations.insertInteractiveOperation({
      ...input,
      id: randomUUID(),
      executor: `host:${hostName}`.slice(0, UsageLedger.EXECUTOR_MAX_LENGTH),
    });
    const owner = await this.operations.interactiveOwner(input);
    if (owner?.teamId !== input.teamId || owner.actor !== input.actor)
      throw CloudProblem.conflict('usage.operation-reused', 'This operation ID was already used.');
  }

  async measureInteractive(
    hostId: string,
    threadId: string,
    operationId: string,
    status: 'measured' | 'unavailable',
    usage?: UsageMeasurement,
  ): Promise<boolean> {
    if (!this.database.enabled) return false;
    const window = INTERACTIVE_USAGE_WINDOW_MS + UsageLedger.LATE_REPORT_MS;
    return this.database.transaction(async (tx) => {
      const operation = await this.operations.recentInteractiveOperation(tx, { hostId, threadId, operationId }, window);
      if (!operation) return false;
      if (status === 'unavailable' || !usage) return this.operations.insertReport(tx, operation, 'unavailable');
      return this.measure(tx, operation, usage);
    });
  }

  async attemptUsage(db: CloudReader, teamId: string, jobIds: string[]): Promise<AttemptUsage[]> {
    if (!jobIds.length) return [];
    const rows = await this.operations.attemptUsage(db, teamId, jobIds);
    return rows.flatMap(({ jobId, attempt, reportStatus, ...usage }) =>
      jobId === null || attempt === null || reportStatus === 'released'
        ? []
        : [{ jobId, attempt, reportStatus, ...usage }],
    );
  }

  private async measure(tx: CloudTransaction, operation: string, usage: UsageMeasurement): Promise<boolean> {
    if (!(await this.operations.insertReport(tx, operation, 'measured'))) return false;
    await this.operations.insertLines(
      tx,
      operation,
      usage.lines.map((line) => {
        const cost = UsageMeasurementBuilder.classifyCost(line);
        return {
          provider: line.provider,
          model: line.model,
          requests: line.requests,
          input: line.input,
          output: line.output,
          cacheRead: line.cacheRead,
          cacheWrite: line.cacheWrite,
          costState: cost.state,
          costUsd: cost.usd === null ? null : String(cost.usd),
        };
      }),
    );
    return true;
  }
}
