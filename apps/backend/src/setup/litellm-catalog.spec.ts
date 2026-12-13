import type { ModelRuntime } from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };
import { describe, expect, it, vi } from 'vitest';
import { ModelCatalogs } from '../pi/model-catalog';
import type { SecretsService } from '../secrets/secrets.service';
import { LiteLlmService } from './litellm.service';

const runtime = {} as ModelRuntime;

describe('Pi model catalog registration', () => {
  it('lists what pi already knows while no catalog is registered', async () => {
    await expect(new ModelCatalogs().refreshCatalog(runtime)).resolves.toBeUndefined();
  });

  it('reaches the LiteLLM refresh once its module started', async () => {
    const catalogs = new ModelCatalogs();
    const liteLlm = new LiteLlmService({} as SecretsService, catalogs);
    const refresh = vi.spyOn(liteLlm, 'refreshCatalog').mockResolvedValue(undefined);

    await catalogs.refreshCatalog(runtime);
    expect(refresh).not.toHaveBeenCalled();

    liteLlm.onModuleInit();
    await catalogs.refreshCatalog(runtime);
    expect(refresh).toHaveBeenCalledWith(runtime);
  });
});
