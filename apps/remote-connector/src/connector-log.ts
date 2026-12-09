import { z } from 'zod';

export class ConnectorLog {
  static readonly lineLength = 200;
  private previous = '';

  constructor(private readonly scope: string) {}

  problem(error: unknown): void {
    this.previous = '';
    console.error(`[remote-connector] ${this.scope}: ${ConnectorLog.describe(error)}`);
  }

  recurring(error: unknown): void {
    const line = ConnectorLog.describe(error);
    if (line !== this.previous) console.error(`[remote-connector] ${this.scope}: ${line}`);
    this.previous = line;
  }

  recovered(): void {
    this.previous = '';
  }

  private static describe(error: unknown): string {
    if (error instanceof z.ZodError) {
      const issue = error.issues.at(0);
      return `unexpected shape at ${issue?.path.join('.') || 'root'}: ${issue?.message ?? 'invalid'}`.slice(
        0,
        ConnectorLog.lineLength,
      );
    }
    if (error instanceof SyntaxError) return 'invalid JSON';
    const message = error instanceof Error ? error.message : String(error);
    const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
    return `${message}${cause}`.split('\n', 1)[0].slice(0, ConnectorLog.lineLength);
  }
}
