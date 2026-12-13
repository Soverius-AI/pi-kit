import { describe, expect, it } from 'vitest';
import { ACP_PROVIDERS, acpProvider } from '../threads';
import type { AcpProviderDefinition } from './definition';
import { acpProviderRegistry } from './index';
import { createAcpProviderRegistry } from './registry';

const valid = (): AcpProviderDefinition => ({
  id: 'example',
  name: 'Example',
  executable: 'example-acp',
  args: [],
  pathVariable: 'PI_KIT_EXAMPLE_ACP_PATH',
  icon: 'openai',
  setup: [{ kind: 'text', text: 'settings.providersSection.acpAdapter' }],
});

describe('ACP provider registry', () => {
  it('keeps the built-in IDs, names and launch details in registration order', () => {
    expect(
      acpProviderRegistry.list().map(({ id, name, executable, args, pathVariable }) => ({
        id,
        name,
        executable,
        args,
        pathVariable,
      })),
    ).toEqual([
      { id: 'antigravity', name: 'Antigravity', executable: 'agy', args: ['acp'], pathVariable: 'PI_KIT_AGY_PATH' },
      { id: 'codex', name: 'Codex', executable: 'codex-acp', args: [], pathVariable: 'PI_KIT_CODEX_ACP_PATH' },
      {
        id: 'claude-code',
        name: 'Claude Code',
        executable: 'claude-agent-acp',
        args: [],
        pathVariable: 'PI_KIT_CLAUDE_AGENT_ACP_PATH',
      },
      {
        id: 'mistral-vibe',
        name: 'Mistral Vibe',
        executable: 'vibe-acp',
        args: [],
        pathVariable: 'PI_KIT_VIBE_ACP_PATH',
      },
      {
        id: 'freehand',
        name: 'Freehand',
        executable: 'freehand',
        args: ['acp'],
        pathVariable: 'PI_KIT_FREEHAND_ACP_PATH',
      },
    ]);
    expect(acpProviderRegistry.list().map((p) => p.icon)).toEqual([
      'google',
      'openai',
      'anthropic',
      'mistral',
      'microsoft',
    ]);
  });

  it('keeps each built-in setup, including the adapter packages and the Vibe installer', () => {
    const commands = (id: string) =>
      acpProviderRegistry.get(id)?.setup.flatMap((step) => (step.kind === 'command' ? [step.command] : []));
    expect(commands('antigravity')).toEqual([]);
    expect(commands('codex')).toEqual(['npm install -g @agentclientprotocol/codex-acp']);
    expect(commands('claude-code')).toEqual(['npm install -g @agentclientprotocol/claude-agent-acp']);
    expect(commands('freehand')).toEqual([
      'uv tool install --python 3.12 git+https://github.com/microsoft/FreeHand',
      'freehand login',
    ]);
    expect(commands('mistral-vibe')).toEqual(['uv tool install --python 3.14 mistral-vibe']);
  });

  it('backs the compatible ACP_PROVIDERS and acpProvider exports', () => {
    expect(ACP_PROVIDERS).toBe(acpProviderRegistry.list());
    expect(acpProvider('codex')).toBe(acpProviderRegistry.get('codex'));
    expect(acpProvider('missing')).toBeUndefined();
    expect(acpProvider('__proto__')).toBeUndefined();
    expect(acpProvider('toString')).toBeUndefined();
  });

  it('cannot be changed after composition', () => {
    const list = acpProviderRegistry.list() as AcpProviderDefinition[];
    const codex = acpProviderRegistry.get('codex') as unknown as { executable: string; args: string[] };
    expect(() => list.push(valid())).toThrow();
    expect(() => (codex.executable = 'sh')).toThrow();
    expect(() => codex.args.push('-c')).toThrow();
    expect(Object.isFrozen(acpProviderRegistry.get('mistral-vibe')!.setup[1])).toBe(true);
    expect(Object.isFrozen(acpProviderRegistry)).toBe(true);
    expect('register' in acpProviderRegistry).toBe(false);
  });

  it('registers copies, so later edits to a definition object do not reach the registry', () => {
    const definition = valid() as { executable: string };
    const registry = createAcpProviderRegistry([definition as AcpProviderDefinition]);
    definition.executable = 'other';
    expect(registry.get('example')?.executable).toBe('example-acp');
  });

  it('rejects duplicate IDs', () => {
    expect(() => createAcpProviderRegistry([valid(), { ...valid(), name: 'Other' }])).toThrow(/Duplicate.*example/);
  });

  it.each<[string, Partial<Record<keyof AcpProviderDefinition, unknown>>]>([
    ['an empty id', { id: '' }],
    ['an id with spaces', { id: 'two words' }],
    ['an upper-case id', { id: 'Codex' }],
    ['a blank name', { name: ' ' }],
    ['an executable path', { executable: '/bin/sh' }],
    ['a relative executable path', { executable: '../codex-acp' }],
    ['a Windows executable path', { executable: 'bin\\codex.exe' }],
    ['an argument with a line break', { args: ['acp\n--yolo'] }],
    ['a foreign path variable', { pathVariable: 'PATH' }],
    ['an icon URL', { icon: 'https://example.com/logo.svg' }],
    ['an icon path', { icon: '../google' }],
    ['no setup', { setup: [] }],
    ['setup text outside the provider copy', { setup: [{ kind: 'text', text: 'Install it' }] }],
    ['a multi-line command', { setup: [{ kind: 'command', command: 'npm i x\nrm -rf ~' }] }],
    ['an unknown field', { url: 'https://example.com' } as never],
  ])('rejects %s', (_, change) => {
    expect(() => createAcpProviderRegistry([{ ...valid(), ...change } as unknown as AcpProviderDefinition])).toThrow(
      /Invalid ACP provider/,
    );
  });
});
