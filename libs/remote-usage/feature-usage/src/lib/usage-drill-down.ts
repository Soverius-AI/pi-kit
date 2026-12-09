import type { UsageQuery } from '@pi-kit/remote-protocol';

export type UsageDrillDown = Partial<Omit<UsageQuery, 'scope'>>;
