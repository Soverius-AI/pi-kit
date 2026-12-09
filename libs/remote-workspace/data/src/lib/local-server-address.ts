export type LocalServerPreset = { id: string; name: string; baseUrl: string };

export class LocalServerAddress {
  static readonly presets: readonly LocalServerPreset[] = [
    { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
    { id: 'lm-studio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
    { id: 'llama', name: 'llama-server / llama-swap', baseUrl: 'http://127.0.0.1:8080/v1' },
  ];

  static managed(listen: string): string {
    const address = listen.trim().replace(/^:/, '127.0.0.1:');
    return `http://${address.replace(/^0\.0\.0\.0:/, '127.0.0.1:')}/v1`;
  }
}
