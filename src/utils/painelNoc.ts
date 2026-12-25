import type {
  AssetGroup,
  AssetStatus,
  MonitoringGroupCount,
  NetworkAsset,
  UserRole,
} from '../types/models';

export const PAINEL_COLUMNS_STORAGE_KEY = 'netpulse_painel_columns';
export const PAINEL_PAGE_SIZE_STORAGE_KEY = 'netpulse_painel_page_size';
export const PAINEL_SORT_FAULTS_STORAGE_KEY = 'netpulse_painel_sort_faults';
export const PAINEL_DOCK_STORAGE_KEY = 'netpulse_painel_dock_position';
export const PAINEL_REFRESH_INTERVAL_MS = 5000;

export function appendCacheBuster(url: string, timestamp: number = Date.now()): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_t=${timestamp}`;
}

export interface ChainedPollSchedulerOptions {
  intervalMs?: number;
  onError?: (err: unknown) => void;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface ChainedPollScheduler {
  start: () => void;
  pause: () => void;
  resume: () => void;
  triggerNow: (customRun?: () => Promise<void>) => Promise<void>;
  stop: () => void;
  isPaused: () => boolean;
  isInFlight: () => boolean;
}

/**
 * Ciclo resiliente com setTimeout encadeado:
 * - O próximo ciclo só é agendado após a requisição atual terminar (try / catch / finally).
 * - Erros transitórios chamam onError e mantêm o loop ativo para tentar novamente.
 * - Um contador de geração garante que pause(), resume() e triggerNow() nunca dupliquem timers.
 */
export function createChainedPollScheduler(
  runFn: () => Promise<void>,
  options: ChainedPollSchedulerOptions = {},
): ChainedPollScheduler {
  const intervalMs = Math.max(500, options.intervalMs ?? PAINEL_REFRESH_INTERVAL_MS);
  const scheduleTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelTimer = options.clearTimer ?? ((id) => clearTimeout(id));

  let stopped = false;
  let paused = false;
  let inFlight = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  function clearPendingTimer(): void {
    if (timerId !== null) {
      cancelTimer(timerId);
      timerId = null;
    }
  }

  function scheduleNext(gen: number): void {
    if (stopped || paused || gen !== generation) return;
    clearPendingTimer();
    timerId = scheduleTimer(() => {
      timerId = null;
      void execute(runFn, gen);
    }, intervalMs);
  }

  async function execute(fn: () => Promise<void>, gen: number): Promise<void> {
    if (stopped || gen !== generation) return;
    clearPendingTimer();
    inFlight = true;
    try {
      await fn();
    } catch (err: unknown) {
      options.onError?.(err);
    } finally {
      inFlight = false;
      if (!stopped && !paused && gen === generation) {
        scheduleNext(gen);
      }
    }
  }

  return {
    start(): void {
      stopped = false;
      paused = false;
      generation += 1;
      clearPendingTimer();
      void execute(runFn, generation);
    },
    pause(): void {
      paused = true;
      generation += 1;
      clearPendingTimer();
    },
    resume(): void {
      if (stopped) return;
      paused = false;
      generation += 1;
      clearPendingTimer();
      void execute(runFn, generation);
    },
    async triggerNow(customRun?: () => Promise<void>): Promise<void> {
      if (stopped) return;
      generation += 1;
      clearPendingTimer();
      const gen = generation;
      await execute(customRun ?? runFn, gen);
    },
    stop(): void {
      stopped = true;
      generation += 1;
      clearPendingTimer();
    },
    isPaused(): boolean {
      return paused;
    },
    isInFlight(): boolean {
      return inFlight;
    },
  };
}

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

/**
 * Agrupa e contabiliza TODOS os ativos cadastrados pelos Grupos de Ativos reais
 * (independentemente de modo de monitoramento ou telemetria ativa).
 * Grupos com 0 ativos são omitidos e ativos sem vínculo aparecem ao final como "Sem grupo".
 */
export function summarizeAssetsByGroup(
  assets: Array<Pick<NetworkAsset, 'grupo_id' | 'grupo'>>,
  groups?: Array<Pick<AssetGroup, 'id' | 'nome' | 'cor' | 'icone'>>,
): MonitoringGroupCount[] {
  const groupCatalog = new Map<number, Pick<AssetGroup, 'id' | 'nome' | 'cor' | 'icone'>>();
  if (groups) {
    for (const g of groups) {
      groupCatalog.set(g.id, g);
    }
  }

  const buckets = new Map<string, MonitoringGroupCount>();

  for (const asset of assets) {
    const rawGroupId =
      typeof asset.grupo_id === 'number' && Number.isInteger(asset.grupo_id) && asset.grupo_id > 0
        ? asset.grupo_id
        : null;

    if (rawGroupId === null) {
      const existing = buckets.get('sem_grupo');
      if (existing) {
        existing.count += 1;
      } else {
        buckets.set('sem_grupo', {
          grupo_id: null,
          nome: 'Sem grupo',
          cor: null,
          icone: null,
          count: 1,
        });
      }
      continue;
    }

    const key = String(rawGroupId);
    const existing = buckets.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }

    const fromAsset = asset.grupo;
    const fromCatalog = groupCatalog.get(rawGroupId);
    const nome = fromAsset?.nome?.trim() || fromCatalog?.nome?.trim() || `Grupo #${rawGroupId}`;
    const cor = fromAsset?.cor ?? fromCatalog?.cor ?? null;
    const icone = fromAsset?.icone ?? fromCatalog?.icone ?? null;

    buckets.set(key, {
      grupo_id: rawGroupId,
      nome,
      cor,
      icone,
      count: 1,
    });
  }

  return Array.from(buckets.values()).sort((a, b) => {
    if (a.grupo_id === null && b.grupo_id !== null) return 1;
    if (a.grupo_id !== null && b.grupo_id === null) return -1;
    if (b.count !== a.count) return b.count - a.count;
    return a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' });
  });
}
