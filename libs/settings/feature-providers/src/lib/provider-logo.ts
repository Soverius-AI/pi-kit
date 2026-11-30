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
  ['openai', 'openai'],
  ['mistral', 'mistral'],
  ['groq', 'groq'],
  ['github-copilot', 'githubcopilot'],
  ['google', 'google'],
  ['google-gemini-cli', 'google'],
  ['google-antigravity', 'google'],
  ['cohere', 'cohere'],
  ['perplexity', 'perplexity'],
  ['xai', 'xai'],
  ['qwen', 'qwen'],
  ['qwen-token-plan', 'qwen'],
  ['qwen-token-plan-cn', 'qwen'],
  ['qwen-token-plan-individual', 'qwen'],
  ['qwen-token-plan-individual-cn', 'qwen'],
  ['kimi', 'kimi'],
  ['moonshotai', 'kimi'],
  ['cerebras', 'cerebras'],
  ['minimax', 'minimax'],
]);

export function providerLogo(id: string): string | undefined {
  const mark = providerMarks.get(id.toLowerCase());
  return mark ? `/provider-logos/${mark}.svg` : undefined;
}
