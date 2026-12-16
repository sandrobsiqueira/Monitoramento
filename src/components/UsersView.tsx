import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  Pencil,
  Search,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type { UserRecord, UserRole } from '../types/models';
import { api } from '../services/api';
import { roleLabel, validateUserInput } from '../utils/validation';

interface UsersViewProps {
  currentUserId: number;
  createSignal: number;
}

interface UserFormState {
  login_id: string;
  full_name: string;
  email: string;
  department: string;
  role: UserRole;
  password: string;
  active: boolean;
}

const EMPTY_USER_FORM: UserFormState = {
  login_id: '',
  full_name: '',
  email: '',
  department: '',
  role: 'monitoramento',
  password: '',
  active: true,
};

export function UsersView({ currentUserId, createSignal }: UsersViewProps) {
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'todos' | UserRole>('todos');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserRecord | null>(null);
  const [form, setForm] = useState<UserFormState>(EMPTY_USER_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  async function fetchUsers() {
    try {
      const res = await api.listUsers();
      setUsers(res.users);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar usuários.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void fetchUsers();
  }, []);

  useEffect(() => {
    if (createSignal > 0) {
      openCreateModal();
    }
  }, [createSignal]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'todos' && u.role !== roleFilter) return false;
      if (!q) return true;
      return (
        u.login_id.toLowerCase().includes(q) ||
        u.full_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.department.toLowerCase().includes(q)
      );
    });
  }, [users, search, roleFilter]);

  function openCreateModal() {
    setEditingUser(null);
    setForm(EMPTY_USER_FORM);
    setError(null);
    setModalOpen(true);
  }

  function openEditModal(u: UserRecord) {
    setEditingUser(u);
    setForm({
      login_id: u.login_id,
      full_name: u.full_name,
      email: u.email,
      department: u.department,
      role: u.role,
      password: '',
      active: u.active,
    });
    setError(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const errMsg = validateUserInput(form, !editingUser);
    if (errMsg) {
      setError(errMsg);
      return;
    }

    setSaving(true);
    try {
      if (editingUser) {
        await api.updateUser(editingUser.id, {
          login_id: form.login_id,
          full_name: form.full_name,
          email: form.email,
          department: form.department,
          role: form.role,
          active: form.active,
          ...(form.password ? { password: form.password } : {}),
        });
        setFeedback(`Usuário "${form.login_id}" atualizado com sucesso.`);
      } else {
        await api.createUser({
          login_id: form.login_id,
          full_name: form.full_name,
          email: form.email,
          department: form.department,
          role: form.role,
          password: form.password,
        });
        setFeedback(`Usuário "${form.login_id}" cadastrado com nível ${roleLabel(form.role)}.`);
      }
      setModalOpen(false);
      await fetchUsers();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar usuário.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(u: UserRecord) {
    setError(null);
    try {
      await api.deleteUser(u.id);
      setConfirmDeleteId(null);
      setFeedback(`Usuário "${u.login_id}" removido.`);
      await fetchUsers();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao remover usuário.');
    }
  }

  async function handleSendRecovery(u: UserRecord) {
    setError(null);
    try {
      const res = await api.sendUserRecovery(u.id);
      setFeedback(res.message);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar código de recuperação.');
    }
  }

  return (
    <div className="space-y-5">
      {/* Access Levels Legend */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
        <div>
          <p className="font-semibold text-slate-900">1. Administração</p>
          <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
            Acesso completo: cadastro de usuários, ativos de rede, monitoramento ao vivo, logs e caixa de e-mails.
          </p>
        </div>
        <div>
          <p className="font-semibold text-slate-900">2. Operação</p>
          <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
            Cadastro e edição de ativos de rede, alertas, testes de ping, monitoramento e logs de inatividade.
          </p>
        </div>
        <div>
          <p className="font-semibold text-slate-900">3. Monitoramento</p>
          <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
            Acesso exclusivo em modo somente leitura ao Painel NOC (/painel): visualização em tempo real dos ativos, telemetria e histórico de falhas.
          </p>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 flex items-center justify-between gap-3"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{feedback}</span>
          </span>
          <button
            type="button"
            aria-label="Fechar aviso"
            onClick={() => setFeedback(null)}
            className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {error && !modalOpen && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Filter & Actions Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-nowrap overflow-x-auto max-w-full items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          {(
            [
              ['todos', 'Todos'],
              ['admin', 'Administração'],
              ['operador', 'Operação'],
              ['monitoramento', 'Monitoramento'],
            ] as Array<['todos' | UserRole, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setRoleFilter(key)}
              className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                roleFilter === key
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <div className="relative sm:w-64">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <label htmlFor="users-search" className="sr-only">
              Buscar usuário
            </label>
            <input
              id="users-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar login, nome, setor..."
              className="w-full min-h-[40px] pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
            />
          </div>

          <button
            type="button"
            onClick={openCreateModal}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <UserPlus className="w-4 h-4" aria-hidden="true" />
            <span>Cadastrar Usuário</span>
          </button>
        </div>
      </div>

      {/* Users Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3" aria-busy="true">
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
          </div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">ID de Login</th>
                    <th className="py-3 px-4">Nome Completo</th>
                    <th className="py-3 px-4">E-mail</th>
                    <th className="py-3 px-4">Setor</th>
                    <th className="py-3 px-4">Nível de Acesso</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filtered.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900">
                        {u.login_id}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-900">{u.full_name}</td>
                      <td className="py-3 px-4 text-slate-600">{u.email}</td>
                      <td className="py-3 px-4 text-slate-600">{u.department}</td>
                      <td className="py-3 px-4 font-medium text-slate-800">{roleLabel(u.role)}</td>
                      <td className="py-3 px-4 text-xs font-semibold">
                        <span className={u.active ? 'text-emerald-700' : 'text-slate-400'}>
                          {u.active ? 'Ativo' : 'Inativo'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        {confirmDeleteId === u.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleDelete(u)}
                              className="min-h-[34px] px-2.5 py-1 rounded-md bg-red-600 text-white text-xs font-medium cursor-pointer"
                            >
                              Confirmar
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="min-h-[34px] px-2.5 py-1 rounded-md border border-slate-200 text-xs text-slate-600 cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              aria-label={`Enviar código de recuperação para ${u.login_id}`}
                              title="Gerar código de recuperação de senha"
                              onClick={() => handleSendRecovery(u)}
                              className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-sky-50 hover:text-sky-700 cursor-pointer"
                            >
                              <KeyRound className="w-4 h-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Editar usuário ${u.login_id}`}
                              onClick={() => openEditModal(u)}
                              className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" aria-hidden="true" />
                            </button>
                            {u.id !== currentUserId && (
                              <button
                                type="button"
                                aria-label={`Excluir usuário ${u.login_id}`}
                                onClick={() => setConfirmDeleteId(u.id)}
                                className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-slate-200">
              {filtered.map((u) => (
                <div key={u.id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-sm text-slate-900">{u.full_name}</p>
                      <p className="text-xs text-slate-500">
                        <span className="font-mono text-slate-700">{u.login_id}</span> · {roleLabel(u.role)}
                      </p>
                    </div>
                    <span className={`text-xs font-semibold ${u.active ? 'text-emerald-700' : 'text-slate-400'}`}>
                      {u.active ? 'Ativo' : 'Inativo'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    {u.email} · {u.department}
                  </p>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => openEditModal(u)}
                      className="flex-1 min-h-[40px] rounded-lg border border-slate-200 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendRecovery(u)}
                      className="flex-1 min-h-[40px] rounded-lg border border-slate-200 text-xs font-medium text-sky-700 cursor-pointer"
                    >
                      Código Senha
                    </button>
                    {u.id !== currentUserId && (
                      <button
                        type="button"
                        onClick={() =>
                          confirmDeleteId === u.id ? handleDelete(u) : setConfirmDeleteId(u.id)
                        }
                        className={`flex-1 min-h-[40px] rounded-lg text-xs font-medium cursor-pointer ${
                          confirmDeleteId === u.id
                            ? 'bg-red-600 text-white'
                            : 'border border-red-200 text-red-700'
                        }`}
                      >
                        {confirmDeleteId === u.id ? 'Confirmar' : 'Excluir'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Create / Edit User Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="user-modal-title"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setModalOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-lg max-h-[92vh] overflow-y-auto bg-white rounded-xl border border-slate-200 p-6 z-10">
            <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200">
              <h2 id="user-modal-title" className="font-display text-lg font-semibold text-slate-900">
                {editingUser ? `Editar Usuário — ${editingUser.login_id}` : 'Cadastrar Novo Usuário'}
              </h2>
              <button
                type="button"
                aria-label="Fechar cadastro de usuário"
                onClick={() => setModalOpen(false)}
                className="w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            {error && (
              <div role="alert" className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="usr-login-id" className="block text-sm font-medium text-slate-700">
                    ID de Login
                  </label>
                  <input
                    id="usr-login-id"
                    type="text"
                    required
                    value={form.login_id}
                    onChange={(e) => setForm({ ...form, login_id: e.target.value })}
                    placeholder="ex.: maria.noc"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="usr-role" className="block text-sm font-medium text-slate-700">
                    Nível de Acesso
                  </label>
                  <select
                    id="usr-role"
                    value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  >
                    <option value="monitoramento">Monitoramento</option>
                    <option value="operador">Operação (Ativos + Monitoramento)</option>
                    <option value="admin">Administração (Acesso Total)</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="usr-fullname" className="block text-sm font-medium text-slate-700">
                  Nome Completo
                </label>
                <input
                  id="usr-fullname"
                  type="text"
                  required
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                  placeholder="Nome e sobrenome"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="usr-email" className="block text-sm font-medium text-slate-700">
                    E-mail
                  </label>
                  <input
                    id="usr-email"
                    type="email"
                    required
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="usuario@empresa.local"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="usr-department" className="block text-sm font-medium text-slate-700">
                    Setor
                  </label>
                  <input
                    id="usr-department"
                    type="text"
                    required
                    value={form.department}
                    onChange={(e) => setForm({ ...form, department: e.target.value })}
                    placeholder="ex.: Redes / NOC"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="usr-password" className="block text-sm font-medium text-slate-700">
                  {editingUser ? 'Nova Senha (deixe em branco para manter)' : 'Senha Inicial (mín. 6 caracteres)'}
                </label>
                <input
                  id="usr-password"
                  type="password"
                  required={!editingUser}
                  minLength={editingUser ? undefined : 6}
                  autoComplete="new-password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  placeholder={editingUser ? 'Opcional' : 'Defina a senha de acesso'}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                />
              </div>

              {editingUser && (
                <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.active}
                    onChange={(e) => setForm({ ...form, active: e.target.checked })}
                    className="w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-600"
                  />
                  <span>Usuário ativo (pode autenticar no sistema)</span>
                </label>
              )}

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[40px] px-5 py-2 rounded-lg bg-sky-600 text-white text-sm font-semibold hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Salvando...' : editingUser ? 'Salvar Usuário' : 'Cadastrar Usuário'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
