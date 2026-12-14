/** Brand marks bundled with the renderer under `/provider-logos/<mark>.svg`. A mark is never a URL or a path. */
export const PROVIDER_MARKS = [
  'anthropic',
  'cerebras',
  'cohere',
  'deepseek',
  'githubcopilot',
  'google',
  'groq',
  'kimi',
  'llama-cpp',
  'microsoft',
  'minimax',
  'mistral',
  'ollama',
  'openai',
  'openrouter',
  'perplexity',
  'qwen',
  'xai',
  'zai',
] as const;
export type ProviderMark = (typeof PROVIDER_MARKS)[number];
