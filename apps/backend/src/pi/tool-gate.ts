import type { ToolInfo } from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };

export type ReadOnlyMode = 'ask-owner' | 'refuse';
export interface ToolSession {
  threadId: string;
  /** `title` is the server's display name for the tool, untrusted and for presentation only. */
  resolve(server: string, registered: string): { name: string; connection: string; title?: string } | undefined;
}

export type ToolDecision =
  | { kind: 'allow' }
  | { kind: 'block'; reason?: string }
  | { kind: 'review'; reason: string }
  | { kind: 'ask'; question: string; remember: boolean; accept(remember: boolean): Promise<boolean> };

/** The host binds one gate before opening sessions. An ordinary thread has no mode. */
export interface ToolGate {
  mode(threadId: string): Promise<ReadOnlyMode | undefined>;
  scope(threadId: string): object | undefined;
  stopped(): boolean;
  decide(session: ToolSession, mode: ReadOnlyMode, tool: ToolInfo, input: unknown): Promise<ToolDecision>;
}

export function readOnlyTool(hints: ToolInfo['annotations'], readServer: boolean): boolean {
  return !hints?.destructiveHint && (hints?.readOnlyHint === true || (hints?.readOnlyHint === undefined && readServer));
}
