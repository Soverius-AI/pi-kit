import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { isOpenAiEndpoint, parseResolver, type OpenAiEndpoint, type SaveOpenAiEndpoint } from '@pi-kit/protocol';
import { z } from 'zod';
import { agentDirOf } from '../pi/pi-resolution';
import { SecretsService } from '../secrets/secrets.service';
import { saveLocalProvider } from './local-models';

const modelsFile = z.object({ providers: z.record(z.string(), z.unknown()).optional() });
const storedEndpoint = z.object({
  api: z.literal('openai-completions'),
  name: z.string(),
  baseUrl: z.string(),
  apiKey: z.string(),
  authHeader: z.boolean(),
  models: z.array(z.object({ id: z.string() })),
});

/** The exact API root is provider-specific. Never append /v1 or probe the server for models. */
function endpointUrl(input: string): string {
  const url = URL.parse(input);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Enter an HTTP or HTTPS base URL without credentials, query parameters or fragments.');
  const base = url.toString().replace(/\/+$/, '');
  if (/\/(chat\/completions|models)$/i.test(base))
    throw new Error('Enter the base URL without /chat/completions or /models.');
  return base;
}

@Injectable()
export class OpenAiEndpointService {
  constructor(private readonly secrets: SecretsService) {}

  private entry(provider: string) {
    if (!isOpenAiEndpoint(provider)) throw new Error('Invalid endpoint identifier.');
    const path = join(agentDirOf(process.env), 'models.json');
    if (!existsSync(path)) return undefined;
    try {
      const file = modelsFile.parse(JSON.parse(readFileSync(path, 'utf8')));
      const entry = file.providers?.[provider];
      return entry === undefined ? undefined : storedEndpoint.parse(entry);
    } catch {
      throw new Error('Check the endpoint configuration in models.json.');
    }
  }

  read(provider: string): OpenAiEndpoint {
    const entry = this.entry(provider);
    if (!entry) throw new Error('This endpoint no longer exists.');
    return {
      provider,
      name: entry.name,
      baseUrl: endpointUrl(entry.baseUrl),
      models: entry.models.map((m) => m.id),
      hasApiKey: entry.authHeader,
    };
  }

  async save(input: SaveOpenAiEndpoint): Promise<OpenAiEndpoint> {
    const provider = input.provider ?? 'custom-openai-' + randomUUID().replaceAll('-', '');
    const baseUrl = endpointUrl(input.baseUrl);
    const previous = this.entry(provider);
    if (input.provider && !previous) throw new Error('This endpoint no longer exists.');
    if (previous && !input.provider) throw new Error('Please save the new endpoint again.');
    const keep = input.apiKey === undefined && previous?.authHeader === true;
    if (keep && endpointUrl(previous.baseUrl) !== baseUrl)
      throw new Error('Enter the API key again when changing the base URL.');
    const key = input.apiKey?.trim();
    const stored = key ? await this.secrets.keep(provider, key) : undefined;
    // Pi interpolates dollar signs in literal models.json values. Keychain resolvers are already formatted for Pi.
    const apiKey = keep
      ? previous.apiKey
      : stored?.storage === 'keychain'
        ? stored.value
        : (stored?.value.replaceAll('$', () => '$$') ?? 'local');
    const models = [...new Set(input.models)];
    const hasApiKey = keep || !!key;
    saveLocalProvider(agentDirOf(process.env), {
      provider,
      baseUrl,
      models,
      providerDetails: { name: input.name, api: 'openai-completions', apiKey, authHeader: hasApiKey },
    });
    if (!keep && previous && stored?.storage !== 'keychain' && parseResolver(previous.apiKey)?.provider === provider)
      await this.secrets.forget(provider);
    return { provider, name: input.name, baseUrl, models, hasApiKey };
  }
}
