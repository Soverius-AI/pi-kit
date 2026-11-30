type LoginProviderResult = { id: string } | { error: string };
type Region = 'international' | 'china' | 'singapore' | 'amsterdam';
type Family = { aliases: readonly string[]; routes: Partial<Record<Region, string>> };

// Grounded in pi-ai/dist/providers, not inferred from provider ID suffixes.
// Qwen Individual and Team use separate credentials/plans despite shared hosts.
// zai and zai-coding-cn both explicitly use /api/coding/paas/v4 (coding plan).
const families: readonly Family[] = [
  {
    aliases: ['qwen'],
    routes: { international: 'qwen-token-plan-individual', china: 'qwen-token-plan-individual-cn' },
  },
  { aliases: [], routes: { international: 'qwen-token-plan', china: 'qwen-token-plan-cn' } },
  { aliases: [], routes: { international: 'minimax', china: 'minimax-cn' } },
  { aliases: [], routes: { international: 'moonshotai', china: 'moonshotai-cn' } },
  { aliases: [], routes: { international: 'zai', china: 'zai-coding-cn' } },
  // SDK README identifies these as Amsterdam and Singapore, respectively.
  // Neither is a unique default for "international"; xiaomi itself is PAYG.
  {
    aliases: ['xiaomi-token-plan'],
    routes: { amsterdam: 'xiaomi-token-plan-ams', china: 'xiaomi-token-plan-cn', singapore: 'xiaomi-token-plan-sgp' },
  },
];

const regionAliases: Readonly<Record<string, Region>> = {
  international: 'international',
  global: 'international',
  china: 'china',
  cn: 'china',
  singapore: 'singapore',
  sgp: 'singapore',
  'ap-southeast-1': 'singapore',
  amsterdam: 'amsterdam',
  ams: 'amsterdam',
};

/** Resolve only installed IDs; never synthesize endpoints or silently ignore --region.
 * Exact IDs win without a region. Only documented families can route regions;
 * explicit regional IDs cannot be contradicted. Names are deliberately not fuzzy matched.
 */
export function resolveLoginProvider(
  providers: readonly { id: string; name: string }[],
  wanted: string,
  region?: string,
): LoginProviderResult {
  const available = new Set(providers.map((provider) => provider.id));
  const installed = (id: string): LoginProviderResult =>
    available.has(id)
      ? { id }
      : {
          error: `Provider "${id}" is not available in this installation. Update the SDK or choose an installed provider ID.`,
        };

  if (region === undefined && available.has(wanted)) return { id: wanted };
  const family = families.find(
    (entry) =>
      (entry.aliases.includes(wanted) && !available.has(wanted)) || Object.values(entry.routes).includes(wanted),
  );
  if (!family) {
    if (!available.has(wanted))
      return {
        error: `Unknown or unavailable provider. Available provider IDs: ${[...available].join(', ') || '(none; install a provider first)'}.`,
      };
    return {
      error: `Provider "${wanted}" does not support --region routing. Omit --region and use its exact provider ID.`,
    };
  }
  // A known but unavailable exact ID must not become a back door to another ID.
  if (!available.has(wanted) && !family.aliases.includes(wanted)) return installed(wanted);
  if (region === undefined) {
    const defaultId = family.routes.international;
    return defaultId
      ? installed(defaultId)
      : {
          error: `Provider "${wanted}" requires --region china, singapore, or amsterdam (or an exact regional provider ID).`,
        };
  }
  const regionKey = region.trim().toLowerCase();
  const normalized = Object.hasOwn(regionAliases, regionKey) ? regionAliases[regionKey] : undefined;
  if (!normalized)
    return {
      error: `Unsupported region "${region}" for "${wanted}". Supported regions: ${Object.keys(family.routes).join(', ')}.`,
    };

  const explicitRegion = (Object.entries(family.routes) as [Region, string][]).find(
    ([key, id]) => key !== 'international' && id === wanted,
  )?.[0];
  // "global" is compatible with either explicitly selected overseas Xiaomi region.
  const compatibleGlobal =
    normalized === 'international' && (explicitRegion === 'singapore' || explicitRegion === 'amsterdam');
  if (explicitRegion && explicitRegion !== normalized && !compatibleGlobal) {
    return {
      error: `Provider "${wanted}" explicitly selects ${explicitRegion}, which conflicts with --region ${region}. Use the matching provider ID or omit --region.`,
    };
  }
  if (compatibleGlobal) return installed(wanted);
  const target = family.routes[normalized];
  if (!target)
    return {
      error: `Region "${region}" is not supported for "${wanted}". Supported regions: ${Object.keys(family.routes).join(', ')}. Choose an exact regional provider ID if needed.`,
    };
  return installed(target);
}
