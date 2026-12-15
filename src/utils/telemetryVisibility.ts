export const HIDDEN_TELEMETRY_STORAGE_KEY = 'netpulse_hidden_telemetry_asset_ids';

export function parseHiddenTelemetryIds(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique = new Set<number>();
    for (const item of parsed) {
      const id = Number(item);
      if (Number.isInteger(id) && id > 0) {
        unique.add(id);
      }
    }
    return Array.from(unique);
  } catch {
    return [];
  }
}

export function loadHiddenTelemetryIds(): number[] {
  if (typeof window === 'undefined') return [];
  try {
    return parseHiddenTelemetryIds(window.localStorage.getItem(HIDDEN_TELEMETRY_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveHiddenTelemetryIds(ids: number[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(HIDDEN_TELEMETRY_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Ignora falhas de armazenamento (ex.: modo privado sem quota)
  }
}

export function toggleHiddenTelemetryId(hiddenIds: number[], assetId: number): number[] {
  if (!Number.isInteger(assetId) || assetId <= 0) return hiddenIds;
  if (hiddenIds.includes(assetId)) {
    return hiddenIds.filter((id) => id !== assetId);
  }
  return [...hiddenIds, assetId];
}

export function showAllTelemetryIds(hiddenIds: number[], scopeAssetIds?: number[]): number[] {
  if (!scopeAssetIds || scopeAssetIds.length === 0) {
    return [];
  }
  const scopeSet = new Set(scopeAssetIds);
  return hiddenIds.filter((id) => !scopeSet.has(id));
}

export function isTelemetryCardVisible(hiddenSet: ReadonlySet<number>, assetId: number): boolean {
  return !hiddenSet.has(assetId);
}
