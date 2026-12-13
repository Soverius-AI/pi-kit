/**
 * Pure helpers for generated UI in the transcript: what the bar above an MCP App says. No Angular, no state.
 */

/** The tool of an MCP App as a short phrase: `open_issue_form` becomes "open issue form". */
export function mcpToolLabel(tool: string | undefined): string | undefined {
  const label = tool?.replace(/[_-]+/g, ' ').trim();
  return label ? label : undefined;
}
