import type { ModelRuntime } from '@earendil-works/pi-coding-agent' with { 'resolution-mode': 'import' };
import { Injectable } from '@nestjs/common';

/** A provider catalog the model picker refreshes before it lists models: setup's LiteLLM proxy. */
export interface ModelCatalog {
  refreshCatalog(runtime: ModelRuntime): Promise<void>;
}

/**
 * Setup registers its catalog when its module starts (ADR-0034). Until then the model picker uses Pi's own list.
 */
@Injectable()
export class ModelCatalogs implements ModelCatalog {
  private catalog: ModelCatalog | undefined;

  register(catalog: ModelCatalog | undefined): void {
    this.catalog = catalog;
  }

  async refreshCatalog(runtime: ModelRuntime): Promise<void> {
    await this.catalog?.refreshCatalog(runtime);
  }
}
