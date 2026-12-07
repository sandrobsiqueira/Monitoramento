import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { buildPaginationRange } from '../utils/pagination';

export { buildPaginationRange, type PaginationToken } from '../utils/pagination';

interface PaginationBarProps {
  totalItems: number;
  currentPage: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  itemLabel?: string;
  pageSizeOptions?: number[];
}

export function PaginationBar({
  totalItems,
  currentPage,
  pageSize,
  onPageChange,
  onPageSizeChange,
  itemLabel = 'ativos',
  pageSizeOptions = [10, 15, 25, 50, 100],
}: PaginationBarProps) {
  if (totalItems === 0) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.max(1, Math.min(totalPages, currentPage));
  const startIndex = (safePage - 1) * pageSize + 1;
  const endIndex = Math.min(totalItems, safePage * pageSize);
  const tokens = buildPaginationRange(safePage, totalPages);

  return (
    <div className="px-4 sm:px-5 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
        <span className="tabular-nums">
          Mostrando{' '}
          <strong className="font-semibold text-slate-900">
            {startIndex}–{endIndex}
          </strong>{' '}
          de <strong className="font-semibold text-slate-900">{totalItems}</strong> {itemLabel}
        </span>

        <label className="inline-flex items-center gap-1.5 text-slate-500">
          <span>Por página:</span>
          <select
            aria-label="Itens por página"
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="min-h-[30px] rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 focus:border-sky-600 focus:outline-none"
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </label>
      </div>

      <nav
        aria-label="Paginação da listagem"
        className="flex flex-wrap items-center gap-1.5"
      >
        <button
          type="button"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          className="min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1 cursor-pointer"
        >
          <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Anterior</span>
        </button>

        {tokens.map((token, idx) =>
          token === 'ellipsis' ? (
            <span
              key={`ellipsis-${idx}`}
              className="px-1.5 text-xs text-slate-400 select-none"
              aria-hidden="true"
            >
              …
            </span>
          ) : (
            <button
              key={token}
              type="button"
              onClick={() => onPageChange(token)}
              aria-current={token === safePage ? 'page' : undefined}
              className={`min-w-[32px] min-h-[32px] px-2 py-1 rounded-lg border text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                token === safePage
                  ? 'bg-sky-600 text-white border-sky-600 shadow-xs'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              {token}
            </button>
          ),
        )}

        <button
          type="button"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
          className="min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1 cursor-pointer"
        >
          <span>Próxima</span>
          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </nav>
    </div>
  );
}
