import React, { useEffect, useRef, useState } from 'react';
import {
  Cctv,
  Check,
  ChevronDown,
  Laptop,
  Monitor,
  Network,
  PcCase,
  Phone,
  Printer,
  RadioTower,
  Router,
  Server,
  Smartphone,
  Waypoints,
  Wifi,
  type LucideIcon,
} from 'lucide-react';
import type { AssetGroup, AssetGroupSummary } from '../types/models';

export interface GroupIconOption {
  id: string;
  label: string;
  Icon: LucideIcon;
}

export const GROUP_ICON_OPTIONS: readonly GroupIconOption[] = [
  { id: 'switch', label: 'Switches', Icon: Network },
  { id: 'router', label: 'Roteadores', Icon: Router },
  { id: 'sdwan', label: 'SD-WAN', Icon: Waypoints },
  { id: 'access-point', label: 'Access Point', Icon: RadioTower },
  { id: 'wifi', label: 'Wi-Fi', Icon: Wifi },
  { id: 'server', label: 'Servidores', Icon: Server },
  { id: 'desktop', label: 'Desktop', Icon: PcCase },
  { id: 'notebook', label: 'Notebooks', Icon: Laptop },
  { id: 'monitor', label: 'Monitores', Icon: Monitor },
  { id: 'telefone-ip', label: 'Telefone IP', Icon: Phone },
  { id: 'camera-ip', label: 'Câmeras IP', Icon: Cctv },
  { id: 'celular', label: 'Celulares', Icon: Smartphone },
];

const ICON_MAP: Record<string, LucideIcon> = {
  switch: Network,
  router: Router,
  sdwan: Waypoints,
  'access-point': RadioTower,
  wifi: Wifi,
  server: Server,
  desktop: PcCase,
  notebook: Laptop,
  monitor: Monitor,
  'telefone-ip': Phone,
  'camera-ip': Cctv,
  celular: Smartphone,
  // Compatibilidade com ícones legados já existentes no banco
  network: Network,
  camera: Cctv,
  printer: Printer,
  layers: Network,
};

export function resolveGroupIconComponent(icone?: string | null): LucideIcon {
  const key = (icone ?? '').trim().toLowerCase();
  return ICON_MAP[key] ?? Network;
}

export function getGroupIconLabel(icone?: string | null): string {
  const key = (icone ?? '').trim().toLowerCase();
  const match = GROUP_ICON_OPTIONS.find((item) => item.id === key);
  if (match) return match.label;
  if (key === 'printer') return 'Impressoras';
  if (key === 'camera') return 'Câmeras IP';
  return 'Rede';
}

interface GroupIconProps {
  icone?: string | null;
  className?: string;
  style?: React.CSSProperties;
}

export function GroupIcon({ icone, className = 'w-3.5 h-3.5', style }: GroupIconProps) {
  const IconComp = resolveGroupIconComponent(icone);
  return <IconComp className={className} style={style} aria-hidden="true" />;
}

interface GroupBadgeProps {
  group: Pick<AssetGroupSummary, 'nome' | 'cor' | 'icone'> | null | undefined;
  size?: 'xs' | 'sm' | 'md';
  emptyVariant?: 'pill' | 'text';
}

export function GroupBadge({
  group,
  size = 'sm',
  emptyVariant = 'text',
}: GroupBadgeProps) {
  if (!group) {
    if (emptyVariant === 'pill') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-500 border border-slate-200">
          Sem grupo
        </span>
      );
    }
    return <span className="text-xs text-slate-400">Sem grupo</span>;
  }

  const color = group.cor || '#0284c7';
  const sizeClasses =
    size === 'xs'
      ? 'gap-1 px-2 py-0.5 text-[11px]'
      : size === 'md'
        ? 'gap-2 px-2.5 py-1 text-xs'
        : 'gap-1.5 px-2.5 py-0.5 text-xs';
  const iconSize = size === 'xs' ? 'w-3 h-3' : 'w-3.5 h-3.5';

  return (
    <span
      className={`inline-flex items-center rounded-full font-semibold border whitespace-nowrap ${sizeClasses}`}
      style={{
        backgroundColor: `${color}1a`,
        borderColor: `${color}55`,
        color,
      }}
      title={`${group.nome} (${getGroupIconLabel(group.icone)})`}
    >
      <GroupIcon icone={group.icone} className={`${iconSize} shrink-0`} style={{ color }} />
      <span>{group.nome}</span>
    </span>
  );
}

interface GroupIconPickerProps {
  value: string;
  color: string;
  onChange: (iconId: string) => void;
}

export function GroupIconPicker({ value, color, onChange }: GroupIconPickerProps) {
  const normalizedSelected = (value || '').trim().toLowerCase();
  const safeColor = /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#0284c7';

  return (
    <div
      role="radiogroup"
      aria-label="Ícone do Grupo"
      className="grid grid-cols-3 sm:grid-cols-4 gap-2"
    >
      {GROUP_ICON_OPTIONS.map((option) => {
        const IconComp = option.Icon;
        const isSelected = normalizedSelected === option.id;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={isSelected}
            title={option.label}
            onClick={() => onChange(option.id)}
            className={`relative flex flex-col items-center justify-center gap-1.5 px-2 py-2.5 rounded-xl border text-center transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-sky-500/30 ${
              isSelected
                ? 'shadow-xs font-semibold'
                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
            }`}
            style={
              isSelected
                ? {
                    borderColor: safeColor,
                    backgroundColor: `${safeColor}18`,
                    color: safeColor,
                  }
                : undefined
            }
          >
            {isSelected && (
              <span
                className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full flex items-center justify-center text-white"
                style={{ backgroundColor: safeColor }}
                aria-hidden="true"
              >
                <Check className="w-2.5 h-2.5 stroke-[3]" />
              </span>
            )}
            <IconComp
              className="w-5 h-5 shrink-0"
              style={isSelected ? { color: safeColor } : undefined}
              aria-hidden="true"
            />
            <span className="text-[11px] leading-tight truncate max-w-full">
              {option.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

interface GroupSelectProps {
  id?: string;
  ariaLabel: string;
  value: string;
  onChange: (value: string) => void;
  groups: AssetGroup[];
  includeAllOption?: boolean;
  allLabel?: string;
  noneValue?: string;
  noneLabel?: string;
  className?: string;
  size?: 'sm' | 'md';
}

export function GroupSelect({
  id,
  ariaLabel,
  value,
  onChange,
  groups,
  includeAllOption = false,
  allLabel = 'Todos os Grupos',
  noneValue = '',
  noneLabel = 'Sem grupo',
  className = '',
  size = 'md',
}: GroupSelectProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const selectedGroup = groups.find((g) => String(g.id) === value) ?? null;
  const isAllSelected = includeAllOption && value === 'todos';
  const heightClass = size === 'sm' ? 'min-h-[38px] text-xs' : 'min-h-[40px] text-xs';

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        id={id}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`w-full ${heightClass} rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20 inline-flex items-center justify-between gap-2 cursor-pointer`}
      >
        <span className="inline-flex items-center gap-2 min-w-0 truncate">
          {selectedGroup ? (
            <>
              <GroupIcon
                icone={selectedGroup.icone}
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: selectedGroup.cor || '#0284c7' }}
              />
              <span className="truncate">{selectedGroup.nome}</span>
            </>
          ) : isAllSelected ? (
            <span className="truncate">{allLabel}</span>
          ) : (
            <span className="truncate text-slate-500">{noneLabel}</span>
          )}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <ul
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 right-0 mt-1 z-40 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg py-1 min-w-[200px]"
        >
          {includeAllOption && (
            <li>
              <button
                type="button"
                role="option"
                aria-selected={value === 'todos'}
                onClick={() => {
                  onChange('todos');
                  setOpen(false);
                }}
                className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                  value === 'todos'
                    ? 'bg-sky-50 text-sky-800 font-semibold'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{allLabel}</span>
                {value === 'todos' && <Check className="w-3.5 h-3.5 text-sky-600 shrink-0" />}
              </button>
            </li>
          )}

          <li>
            <button
              type="button"
              role="option"
              aria-selected={value === noneValue}
              onClick={() => {
                onChange(noneValue);
                setOpen(false);
              }}
              className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                value === noneValue
                  ? 'bg-sky-50 text-sky-800 font-semibold'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <span>{noneLabel}</span>
              {value === noneValue && <Check className="w-3.5 h-3.5 text-sky-600 shrink-0" />}
            </button>
          </li>

          {groups.length > 0 && <li className="my-1 border-t border-slate-100" aria-hidden="true" />}

          {groups.map((g) => {
            const gVal = String(g.id);
            const active = value === gVal;
            return (
              <li key={g.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChange(gVal);
                    setOpen(false);
                  }}
                  className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                    active
                      ? 'bg-sky-50 text-sky-900 font-semibold'
                      : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 min-w-0 truncate">
                    <span
                      className="w-5 h-5 rounded-md inline-flex items-center justify-center shrink-0 border"
                      style={{
                        backgroundColor: `${g.cor}18`,
                        borderColor: `${g.cor}44`,
                        color: g.cor,
                      }}
                    >
                      <GroupIcon icone={g.icone} className="w-3.5 h-3.5" style={{ color: g.cor }} />
                    </span>
                    <span className="truncate">{g.nome}</span>
                  </span>
                  {active && <Check className="w-3.5 h-3.5 text-sky-600 shrink-0" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
