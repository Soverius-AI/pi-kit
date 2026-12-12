/** Explicit bundled brand marks. Never construct an asset URL from a user-defined provider ID. */
const providerMarks = new Map<string, string>([
  ['anthropic', 'anthropic'],
  ['openrouter', 'openrouter'],
  ['ollama', 'ollama'],
  ['llama.cpp', 'llama-cpp'],
  ['llama-swap', 'llama-cpp'],
  ['deepseek', 'deepseek'],
  ['zai', 'zai'],
  ['z-ai', 'zai'],
  ['zai-coding-plan', 'zai'],
  ['zai-coding-cn', 'zai'],
  ['openai', 'openai'],
  ['codex', 'openai'],
  ['claude-code', 'anthropic'],
  ['antigravity', 'google'],
  ['mistral', 'mistral'],
  ['groq', 'groq'],
  ['github-copilot', 'githubcopilot'],
  ['google', 'google'],
  ['google-vertex', 'google'],
  ['google-gemini-cli', 'google'],
  ['google-antigravity', 'google'],
  ['google-ai-ultra', 'google'],
  ['cohere', 'cohere'],
  ['perplexity', 'perplexity'],
  ['xai', 'xai'],
  ['qwen', 'qwen'],
  ['qwen-token-plan', 'qwen'],
  ['qwen-token-plan-cn', 'qwen'],
  ['qwen-token-plan-individual', 'qwen'],
  ['qwen-token-plan-individual-cn', 'qwen'],
  ['kimi', 'kimi'],
  ['kimi-coding', 'kimi'],
  ['moonshotai', 'kimi'],
  ['moonshotai-cn', 'kimi'],
  ['cerebras', 'cerebras'],
  ['minimax', 'minimax'],
  ['minimax-cn', 'minimax'],
]);

const colorMarks = new Set([
  'anthropic',
  'cerebras',
  'cohere',
  'deepseek',
  'google',
  'kimi',
  'minimax',
  'mistral',
  'openrouter',
  'perplexity',
  'qwen',
]);

export interface ProviderLogo {
  src: string;
  color: boolean;
}

export function providerLogo(id: string): ProviderLogo | undefined {
  const mark = providerMarks.get(id.toLowerCase());
  return mark ? { src: `/provider-logos/${mark}.svg`, color: colorMarks.has(mark) } : undefined;
}
