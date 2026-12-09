import { LocalServerAddress } from './local-server-address';

describe('LocalServerAddress', () => {
  it('offers Ollama, LM Studio and llama-server with their default addresses', () => {
    expect(LocalServerAddress.presets.map(({ name, baseUrl }) => [name, baseUrl])).toEqual([
      ['Ollama', 'http://127.0.0.1:11434/v1'],
      ['LM Studio', 'http://127.0.0.1:1234/v1'],
      ['llama-server / llama-swap', 'http://127.0.0.1:8080/v1'],
    ]);
  });

  it('turns the listener of the managed llama-swap into the address to test', () => {
    expect(LocalServerAddress.managed('127.0.0.1:8080')).toBe('http://127.0.0.1:8080/v1');
    expect(LocalServerAddress.managed(':9292')).toBe('http://127.0.0.1:9292/v1');
    expect(LocalServerAddress.managed('0.0.0.0:8080')).toBe('http://127.0.0.1:8080/v1');
  });
});
