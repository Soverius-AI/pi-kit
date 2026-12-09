import {
  RemoteUsageFrameSchema,
  RunnerResult,
  USAGE_MAX_LINES,
  UsageMeasurementSchema,
  UsageMeasurementBuilder,
} from '@pi-kit/remote-protocol';
import { expect, it } from 'vitest';

const line = { provider: 'p', model: 'm', requests: 1, input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };

it('never treats an aggregate price of zero as a known zero when tokens were used', () => {
  expect(UsageMeasurementBuilder.classifyCost({ ...line, cost: 0 })).toEqual({ state: 'unknown', usd: null });
  expect(UsageMeasurementBuilder.classifyCost(line)).toEqual({ state: 'unknown', usd: null });
  expect(UsageMeasurementBuilder.classifyCost({ ...line, cost: 0.25 })).toEqual({ state: 'estimated', usd: 0.25 });
  expect(UsageMeasurementBuilder.classifyCost({ ...line, requests: 0, input: 0, output: 0 })).toEqual({
    state: 'zero',
    usd: null,
  });
});

it('keeps a model line unpriced when any of its turns had tokens but no price', () => {
  const measured = UsageMeasurementBuilder.fromCharges([
    { provider: 'p', model: 'm', input: 10, output: 1, cost: 0.5 },
    { provider: 'p', model: 'm', input: 10, output: 1, cost: 0 },
  ]);
  expect(measured.lines).toEqual([
    { provider: 'p', model: 'm', requests: 2, input: 20, output: 2, cacheRead: 0, cacheWrite: 0 },
  ]);
  expect(UsageMeasurementBuilder.classifyCost(measured.lines[0]).state).toBe('unknown');
});

it('bounds the lines while keeping token totals exact and the result schema-valid', () => {
  const charges = Array.from({ length: 40 }, (_, i) => ({
    provider: 'prov ider',
    model: `model-${i}`,
    input: i + 1,
    output: 1,
    cost: 0.01,
  }));
  const measured = UsageMeasurementBuilder.fromCharges(charges);
  expect(measured.lines.length).toBeLessThanOrEqual(USAGE_MAX_LINES);
  expect(measured.lines.reduce((sum, l) => sum + l.input, 0)).toBe(charges.reduce((sum, c) => sum + c.input, 0));
  expect(measured.lines.reduce((sum, l) => sum + l.requests, 0)).toBe(40);
  expect(measured.lines.every((l) => l.provider === 'prov_ider' || l.provider === 'other')).toBe(true);
  expect(UsageMeasurementSchema.safeParse(measured).success).toBe(true);
});

it('accepts results from runners that predate usage, and rejects unbounded usage', () => {
  const result = { status: 'succeeded', report: '', diff: '', check: 'passed', logs: [] };
  expect(RunnerResult.safeParse(result).success).toBe(true);
  expect(RunnerResult.safeParse({ ...result, usage: { lines: [] } }).success).toBe(true);
  const tooMany = Array.from({ length: USAGE_MAX_LINES + 1 }, (_, i) => ({ ...line, model: `m${i}` }));
  expect(RunnerResult.safeParse({ ...result, usage: { lines: tooMany } }).success).toBe(false);
  expect(RunnerResult.safeParse({ ...result, usage: { lines: [{ ...line, prompt: 'secret' }] } }).success).toBe(false);
});

it('only carries counts and model identity in a connector usage frame', () => {
  const frame = {
    version: 1,
    type: 'usage',
    threadId: 'thread-1',
    operationId: '5a8a2f0e-1b9b-4b7e-8e4e-2b6f4b0f9d21',
    status: 'measured',
    measurement: { lines: [line] },
  };
  expect(RemoteUsageFrameSchema.safeParse(frame).success).toBe(true);
  expect(RemoteUsageFrameSchema.safeParse({ ...frame, text: 'prompt' }).success).toBe(false);
  expect(RemoteUsageFrameSchema.safeParse({ ...frame, measurement: undefined }).success).toBe(false);
  expect(RemoteUsageFrameSchema.safeParse({ ...frame, status: 'unavailable', measurement: undefined }).success).toBe(
    true,
  );
});
