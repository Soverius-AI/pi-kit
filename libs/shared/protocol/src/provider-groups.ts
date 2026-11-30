/** Presentation only: keep connection IDs intact for model selection, pins and saved defaults. */
export function providerFamily(provider: { id: string; name?: string }): { id: string; name: string } {
  const llama = /(?:^|[^a-z0-9])llama(?:[._ -]?cpp|[._ -]?swap)(?:$|[^a-z0-9])/i;
  return llama.test(provider.id) || llama.test(provider.name ?? '')
    ? { id: 'llama.cpp', name: 'llama.cpp' }
    : { id: provider.id, name: provider.name ?? provider.id };
}

/** Settings can group Qwen connections, but model pickers must distinguish plans with identical model IDs. */
export function providerConnectionFamily(provider: { id: string; name?: string }): { id: string; name: string } {
  if (/^qwen-token-plan(?:-individual)?(?:-cn)?$/.test(provider.id)) return { id: 'qwen-token-plan', name: 'Qwen' };
  return providerFamily(provider);
}

/** One display group per provider family, preserving connection order and credential IDs. */
export function groupProviders<T extends { id: string; name?: string }>(
  providers: readonly T[],
  familyOf = providerFamily,
): { id: string; name: string; connections: T[] }[] {
  const groups = new Map<string, { id: string; name: string; connections: T[] }>();
  for (const provider of providers) {
    const family = familyOf(provider);
    const group = groups.get(family.id);
    if (group) group.connections.push(provider);
    else groups.set(family.id, { ...family, connections: [provider] });
  }
  return [...groups.values()];
}
