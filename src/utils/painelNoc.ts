import type { AssetStatus, NetworkAsset, UserRole } from '../types/models';

export const PAINEL_COLUMNS_STORAGE_KEY = 'netpulse_painel_columns';
export const PAINEL_PAGE_SIZE_STORAGE_KEY = 'netpulse_painel_page_size';
export const PAINEL_SORT_FAULTS_STORAGE_KEY = 'netpulse_painel_sort_faults';
export const PAINEL_DOCK_STORAGE_KEY = 'netpulse_painel_dock_position';

export type PainelColumnOption = 'auto' | 1 | 2 | 3 | 4 | 5 | 6;
export type PainelPageSizeOption = 'all' | 24 | 48 | 96 | 144;
export type PainelKpiFilter = 'todos' | 'online' | 'alerta' | 'offline' | 'falha';
export type PainelDockPosition = 'left' | 'top' | 'right' | 'bottom';

export const VALID_PAINEL_COLUMNS: readonly PainelColumnOption[] = ['auto', 1, 2, 3, 4, 5, 6];
export const VALID_PAINEL_PAGE_SIZES: readonly PainelPageSizeOption[] = ['all', 24, 48, 96, 144];
export const VALID_PAINEL_DOCK_POSITIONS: readonly PainelDockPosition[] = [
  'left',
  'top',
  'right',
  'bottom',
];

export function isPainelPathname(pathname: string): boolean {
  return /^\/painel(\/|$)/i.test(pathname.trim());
}

export function isRoleRestrictedToPainel(role: UserRole): boolean {
  return role === 'monitoramento';
}

export function resolvePostLoginPathname(role: UserRole, currentPathname: string): string {
  if (isRoleRestrictedToPainel(role)) {
    return '/painel';
  }
  return isPainelPathname(currentPathname) ? '/painel' : '/';
}

export function parsePainelColumns(raw: string | null): PainelColumnOption {
  if (!raw) return 3;
  if (raw === 'auto') return 'auto';
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= 6) {
    return n as PainelColumnOption;
  }
  return 3;
}

export function loadPainelColumns(): PainelColumnOption {
  if (typeof window === 'undefined') return 3;
  try {
    return parsePainelColumns(window.localStorage.getItem(PAINEL_COLUMNS_STORAGE_KEY));
  } catch {
    return 3;
  }
}

export function savePainelColumns(cols: PainelColumnOption): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PAINEL_COLUMNS_STORAGE_KEY, String(cols));
  } catch {
    // ignore storage errors
  }
}

export function parsePainelPageSize(raw: string | null): PainelPageSizeOption {
  if (!raw || raw === 'all') return 'all';
  const n = Number(raw);
  if (n === 24 || n === 48 || n === 96 || n === 144) {
    return n;
  }
  return 'all';
}

export function loadPainelPageSize(): PainelPageSizeOption {
  if (typeof window === 'undefined') return 'all';
  try {
    return parsePainelPageSize(window.localStorage.getItem(PAINEL_PAGE_SIZE_STORAGE_KEY));
  } catch {
    return 'all';
  }
}

export function savePainelPageSize(pageSize: PainelPageSizeOption): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PAINEL_PAGE_SIZE_STORAGE_KEY, String(pageSize));
  } catch {
    // ignore storage errors
  }
}

export function loadPainelSortFaults(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(PAINEL_SORT_FAULTS_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function savePainelSortFaults(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PAINEL_SORT_FAULTS_STORAGE_KEY, String(enabled));
  } catch {
    // ignore storage errors
  }
}

export function parsePainelDockPosition(raw: string | null): PainelDockPosition {
  if (raw === 'left' || raw === 'top' || raw === 'right' || raw === 'bottom') {
    return raw;
  }
  return 'left';
}

export function loadPainelDockPosition(): PainelDockPosition {
  if (typeof window === 'undefined') return 'left';
  try {
    return parsePainelDockPosition(window.localStorage.getItem(PAINEL_DOCK_STORAGE_KEY));
  } catch {
    return 'left';
  }
}

export function savePainelDockPosition(pos: PainelDockPosition): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PAINEL_DOCK_STORAGE_KEY, pos);
  } catch {
    // ignore storage errors
  }
}

function statusSeverityRank(status: AssetStatus): number {
  switch (status) {
    case 'offline':
      return 0;
    case 'alerta':
      return 1;
    case 'online':
      return 2;
  }
}

export function sortPainelAssets(
  assets: NetworkAsset[],
  prioritizeFaults: boolean,
): NetworkAsset[] {
  if (!prioritizeFaults) return assets;
  return [...assets].sort((a, b) => {
    const rankDiff = statusSeverityRank(a.status) - statusSeverityRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
  });
}

export function getPainelGridClass(columns: PainelColumnOption): string {
  switch (columns) {
    case 'auto':
      return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4';
    case 1:
      return 'grid-cols-1';
    case 2:
      return 'grid-cols-1 md:grid-cols-2';
    case 3:
      return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3';
    case 4:
      return 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';
    case 5:
      return 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5';
    case 6:
      return 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6';
  }
}

export function getVisiblePageNumbers(
  currentPage: number,
  totalPages: number,
): Array<number | 'ellipsis'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages: Array<number | 'ellipsis'> = [1];
  const start = Math.max(2, currentPage - 1);
  const end = Math.min(totalPages - 1, currentPage + 1);

  if (start > 2) pages.push('ellipsis');
  for (let p = start; p <= end; p++) {
    pages.push(p);
  }
  if (end < totalPages - 1) pages.push('ellipsis');
  pages.push(totalPages);
  return pages;
}
