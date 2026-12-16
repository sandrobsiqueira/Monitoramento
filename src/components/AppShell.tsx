import React, { useState } from 'react';
import {
  Activity,
  Cpu,
  Database,
  ExternalLink,
  Layers,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  Network,
  Radar,
  Server,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';
import type { UserRecord } from '../types/models';
import type { ThemeMode } from '../hooks/useTheme';
import { canManageAssets, canManageUsers, roleLabel } from '../utils/validation';
import pkg from '../../package.json';

const APP_VERSION = pkg.version;
const CURRENT_YEAR = new Date().getFullYear();

export type AppSection =
  | 'monitoring'
  | 'hardware'
  | 'inventory'
  | 'groups'
  | 'assets'
  | 'users'
  | 'logs'
  | 'settings';

interface AppShellProps {
  user: UserRecord;
  activeSection: AppSection;
  activeAlertCount: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onSelectSection: (section: AppSection) => void;
  onLogout: () => void;
  primaryAction?: React.ReactNode;
  children: React.ReactNode;
}

interface NavItem {
  id: AppSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  visible: boolean;
}

const SECTION_TITLES: Record<AppSection, string> = {
  monitoring: 'Monitoramento em Tempo Real',
  hardware: 'Hardware da Máquina',
  inventory: 'Descoberta ARP & Inventário',
  groups: 'Grupos de Ativos de Rede',
  assets: 'Cadastro de Ativo de Rede',
  users: 'Gerenciamento de Usuários',
  logs: 'Logs, E-mails e Auditoria',
  settings: 'Configurações do Sistema',
};

export function AppShell({
  user,
  activeSection,
  activeAlertCount,
  theme,
  onToggleTheme,
  onSelectSection,
  onLogout,
  primaryAction,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isDark = theme === 'dark';

  const allNavItems: NavItem[] = [
    {
      id: 'monitoring',
      label: 'Monitoramento',
      icon: Activity,
      visible: true,
    },
    {
      id: 'hardware',
      label: 'Hardware da Máquina',
      icon: Cpu,
      visible: true,
    },
    {
      id: 'assets',
      label: 'Ativos',
      icon: Server,
      visible: canManageAssets(user.role),
    },
    {
      id: 'inventory',
      label: 'Descoberta & Inventário',
      icon: Radar,
      visible: true,
    },
    {
      id: 'groups',
      label: 'Grupos de Ativos',
      icon: Layers,
      visible: true,
    },
    {
      id: 'logs',
      label: 'Logs e Banco',
      icon: Database,
      visible: true,
    },
    {
      id: 'users',
      label: 'Usuários',
      icon: Users,
      visible: canManageUsers(user.role),
    },
    {
      id: 'settings',
      label: 'Configurações do Sistema',
      icon: Settings,
      visible: canManageUsers(user.role),
    },
  ];
  const navItems = allNavItems.filter((item) => item.visible);

  const handleNavClick = (section: AppSection) => {
    onSelectSection(section);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Desktop Fixed Sidebar (256px) */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 z-20">
        <div className="h-16 px-6 flex items-center gap-3 border-b border-slate-200 shrink-0 bg-[#288697] dark:bg-slate-900">
          <div className="w-8 h-8 rounded-lg bg-sky-600 flex items-center justify-center shrink-0">
            <Network className="w-4 h-4 text-white" aria-hidden="true" />
          </div>
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
            NetPulse Local
          </span>
        </div>

        <nav aria-label="Navegação principal" className="flex-1 px-3 py-5 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full min-h-[42px] flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-sky-50 text-sky-800'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${active ? 'text-sky-700' : 'text-slate-400'}`}
                    aria-hidden="true"
                  />
                  <span>{item.label}</span>
                </span>
                {item.id === 'monitoring' && activeAlertCount > 0 && (
                  <span className="text-xs font-mono font-semibold text-red-600 tabular-nums">
                    {activeAlertCount}
                  </span>
                )}
              </button>
            );
          })}

          <a
            href="/painel"
            target="_blank"
            rel="noopener noreferrer"
            title="Abrir Painel NOC em nova aba (sem menu lateral)"
            className="w-full min-h-[42px] flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span className="flex items-center gap-3">
              <LayoutGrid className="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true" />
              <span>Painel</span>
            </span>
            <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
          </a>
        </nav>

        {/* Left Sidebar Theme Toggle */}
        <div className="px-3 pb-3">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-pressed={isDark}
            aria-label={isDark ? 'Alternar para tema claro' : 'Alternar para tema escuro'}
            title={isDark ? 'Alternar para tema claro' : 'Alternar para tema escuro'}
            className="w-full min-h-[42px] flex items-center justify-between px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span className="flex items-center gap-3">
              {isDark ? (
                <Moon className="w-4 h-4 text-sky-400 shrink-0" aria-hidden="true" />
              ) : (
                <Sun className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />
              )}
              <span>{isDark ? 'Tema Escuro' : 'Tema Claro'}</span>
            </span>
            <span
              aria-hidden="true"
              className={`w-9 h-5 rounded-full p-0.5 transition-colors flex items-center ${
                isDark ? 'bg-sky-600 justify-end' : 'bg-slate-300 justify-start'
              }`}
            >
              <span className="w-4 h-4 rounded-full bg-white shadow-xs block" />
            </span>
          </button>
        </div>

        <div className="p-4 border-t border-slate-200">
          <div className="px-2">
            <p className="text-sm font-semibold text-slate-900 truncate">{user.full_name}</p>
            <p className="mt-0.5 text-xs text-slate-500 truncate">
              <span className="font-mono">{user.login_id}</span>
              <span aria-hidden="true"> · </span>
              <span>{roleLabel(user.role)}</span>
            </p>
            <p className="text-xs text-slate-400 truncate">{user.department}</p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="mt-3 w-full min-h-[40px] flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Encerrar Sessão</span>
          </button>
        </div>
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] bg-white h-full flex flex-col border-r border-slate-200 z-50">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="font-display text-base font-bold text-slate-900">
                NetPulse Local
              </span>
              <button
                type="button"
                aria-label="Fechar menu de navegação"
                onClick={() => setMobileMenuOpen(false)}
                className="w-10 h-10 flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <nav aria-label="Navegação mobile" className="flex-1 px-3 py-4 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`w-full min-h-[44px] flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-sky-50 text-sky-800'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>{item.label}</span>
                    </span>
                    {item.id === 'monitoring' && activeAlertCount > 0 && (
                      <span className="text-xs font-mono font-semibold text-red-600 tabular-nums">
                        {activeAlertCount}
                      </span>
                    )}
                  </button>
                );
              })}

              <a
                href="/painel"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setMobileMenuOpen(false)}
                className="w-full min-h-[44px] flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-3">
                  <LayoutGrid className="w-4 h-4 shrink-0 text-slate-400" aria-hidden="true" />
                  <span>Painel</span>
                </span>
                <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              </a>
            </nav>

            <div className="px-3 pb-3">
              <button
                type="button"
                onClick={onToggleTheme}
                aria-pressed={isDark}
                aria-label={isDark ? 'Alternar para tema claro' : 'Alternar para tema escuro'}
                className="w-full min-h-[44px] flex items-center justify-between px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <span className="flex items-center gap-3">
                  {isDark ? (
                    <Moon className="w-4 h-4 text-sky-400 shrink-0" aria-hidden="true" />
                  ) : (
                    <Sun className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />
                  )}
                  <span>{isDark ? 'Tema Escuro' : 'Tema Claro'}</span>
                </span>
                <span
                  aria-hidden="true"
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors flex items-center ${
                    isDark ? 'bg-sky-600 justify-end' : 'bg-slate-300 justify-start'
                  }`}
                >
                  <span className="w-4 h-4 rounded-full bg-white shadow-xs block" />
                </span>
              </button>
            </div>

            <div className="p-4 border-t border-slate-200">
              <p className="text-sm font-semibold text-slate-900 truncate">{user.full_name}</p>
              <p className="text-xs text-slate-500 truncate">
                {user.login_id} · {roleLabel(user.role)}
              </p>
              <button
                type="button"
                onClick={onLogout}
                className="mt-3 w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>Encerrar Sessão</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Bar (h-14 on mobile = 56px, h-16 on desktop) */}
        <header className="sticky top-0 z-10 h-14 lg:h-16 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Abrir menu de navegação"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden w-10 h-10 -ml-2 flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 shrink-0 cursor-pointer"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <h1 className="font-display text-base sm:text-lg font-semibold text-slate-900 truncate">
                {SECTION_TITLES[activeSection]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {primaryAction}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {children}
        </main>

        <footer className="mt-auto border-t border-slate-200/70 dark:border-slate-800/80 px-4 sm:px-6 lg:px-8 py-3">
          <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-1 text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
            <span>© {CURRENT_YEAR} Desenvolvido por Sandro B. Siqueira</span>
            <span className="font-mono tabular-nums opacity-80">
              NetPulse Local · v{APP_VERSION}
            </span>
          </div>
        </footer>
      </div>
    </div>
  );
}
