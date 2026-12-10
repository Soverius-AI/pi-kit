import { describe, expect, it } from 'vitest';
import { mcpToolLabel } from './genui';

describe('mcpToolLabel', () => {
  it('turns a tool name into a phrase', () => {
    expect(mcpToolLabel('open_issue_form')).toBe('open issue form');
    expect(mcpToolLabel('create-issue')).toBe('create issue');
    expect(mcpToolLabel(undefined)).toBeUndefined();
    expect(mcpToolLabel('')).toBeUndefined();
  });
});
