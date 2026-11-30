# Bundled provider marks

- `llama-cpp.svg` — ggml-org/llama.cpp `tools/ui/src/lib/assets/logo.svg` (MIT repository), retrieved 2026-10-23.
- `ollama.svg` — [Simple Icons v16.1.0](https://github.com/simple-icons/simple-icons) (`icons/ollama.svg`, CC0), retrieved 2026-10-23.
- `githubcopilot.svg`, `groq.svg`, `openai.svg`, `xai.svg`, `zai.svg` — monochrome marks from [Lobe Icons](https://github.com/lobehub/lobe-icons) `packages/static-svg/icons/<name>.svg`, commit `7d7d0379f18b114a4009dc5cb85a7c375284f31b` (MIT).
- `cerebras.svg`, `cohere.svg`, `deepseek.svg`, `google.svg`, `kimi.svg`, `minimax.svg`, `mistral.svg`, `openrouter.svg`, `perplexity.svg`, `qwen.svg` — full-color `<name>-color.svg` variants from the same Lobe Icons commit. `anthropic.svg` uses `claude-color.svg`.

Lobe Icons maintains the icon paths; brand names and marks remain their owners' trademarks.

These are local assets; the Providers UI never downloads logos at runtime. Add only an explicitly mapped, trusted provider identity. Model-specific llama.cpp connections can use a recognized model-family mark (for example, DeepSeek or GLM → Z.ai). Unknown/user-named endpoints use their initials instead.
