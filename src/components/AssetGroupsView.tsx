import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { AssetGroup, UserRole } from '../types/models';
import { api } from '../services/api';
import { canManageAssets } from '../utils/validation';

interface AssetGroupsViewProps {
  userRole: UserRole;
  createSignal: number;
  onGroupsChanged: () => Promise<void>;
}

const COLOR_PRESETS = [
  '#0284c7',
  '#2563eb',
  '#7c3aed',
  '#0d9488',
  '#16a34a',
  '#d97706',
  '#ea580c',
  '#dc2626',
  '#db2777',
  '#475569',
];

export function AssetGroupsView({
  userRole,
  createSignal,
  onGroupsChanged,
}: AssetGroupsViewProps) {
  const [groups, setGroups] = useState<AssetGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<AssetGroup | null>(null);
  const [nome, setNome] = useState('');
  const [descricao, setDescricao] = useState('');
  const [cor, setCor] = useState('#0284c7');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AssetGroup | null>(null);

  const canEdit = canManageAssets(userRole);

  async function loadGroups() {
    setLoading(true);
    try {
      const res = await api.listGroups();
      setGroups(res.groups);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao carregar grupos de ativos.',
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadGroups();
  }, []);

  useEffect(() => {
    if (createSignal > 0 && canEdit) {
      openCreateModal();
    }
  }, [createSignal, canEdit]);

  function openCreateModal() {
    setEditingGroup(null);
    setNome('');
    setDescricao('');
    setCor('#0284c7');
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(group: AssetGroup) {
    setEditingGroup(group);
    setNome(group.nome);
    setDescricao(group.descricao);
    setCor(group.cor || '#0284c7');
    setFormError(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (nome.trim().length < 2) {
      setFormError('Informe o nome do grupo (mínimo 2 caracteres).');
      return;
    }

    setSaving(true);
    try {
      if (editingGroup) {
        await api.updateGroup(editingGroup.id, {
          nome: nome.trim(),
          descricao: descricao.trim(),
          cor,
        });
        setFeedback({ type: 'success', text: `Grupo "${nome.trim()}" atualizado com sucesso.` });
      } else {
        await api.createGroup({
          nome: nome.trim(),
          descricao: descricao.trim(),
          cor,
        });
        setFeedback({ type: 'success', text: `Grupo "${nome.trim()}" criado com sucesso.` });
      }
      setModalOpen(false);
      await loadGroups();
      await onGroupsChanged();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Não foi possível salvar o grupo.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!confirmDelete) return;
    try {
      await api.deleteGroup(confirmDelete.id);
      setFeedback({
        type: 'success',
        text: `Grupo "${confirmDelete.nome}" excluído. Os ativos vinculados permanecem cadastrados como "Sem grupo".`,
      });
      setConfirmDelete(null);
      await loadGroups();
      await onGroupsChanged();
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao excluir o grupo.',
      });
    }
  }

  const totalLinkedAssets = groups.reduce((acc, g) => acc + g.ativos_count, 0);

  return (
    <div className="space-y-5">
      {/* Header / Actions */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Organização por Grupos de Equipamentos
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {groups.length} grupo(s) cadastrado(s) · {totalLinkedAssets} ativo(s) vinculado(s). Todas as alterações são registradas na Auditoria.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadGroups()}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Atualizar</span>
          </button>
          {canEdit && (
            <button
              type="button"
              onClick={openCreateModal}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Novo Grupo</span>
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`rounded-xl border px-4 py-3 text-xs flex items-start justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Fechar mensagem"
            className="p-1 rounded hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Groups Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3" aria-busy="true">
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
            <div className="h-10 bg-slate-100 rounded animate-pulse" />
          </div>
        ) : groups.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Layers className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-900">Nenhum grupo cadastrado</p>
            <p className="text-xs text-slate-500">
              Crie grupos como Switches, Roteadores, Servidores, Access Points ou Impressoras para organizar seus ativos.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Grupo / Identificação Visual</th>
                  <th className="py-3 px-4">Descrição</th>
                  <th className="py-3 px-4 text-center">Ativos Vinculados</th>
                  <th className="py-3 px-4">Atualizado em</th>
                  {canEdit && <th className="py-3 px-4 text-right">Ações</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {groups.map((group) => (
                  <tr key={group.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs font-semibold border"
                        style={{
                          backgroundColor: `${group.cor}1a`,
                          borderColor: `${group.cor}55`,
                          color: group.cor,
                        }}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: group.cor }}
                          aria-hidden="true"
                        />
                        <span>{group.nome}</span>
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 max-w-md">
                      {group.descricao || '—'}
                    </td>
                    <td className="py-3 px-4 text-center font-mono text-xs font-semibold text-slate-800 tabular-nums">
                      {group.ativos_count}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-500 whitespace-nowrap tabular-nums">
                      {new Date(group.updated_at).toLocaleString('pt-BR')}
                    </td>
                    {canEdit && (
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(group)}
                            aria-label={`Editar grupo ${group.nome}`}
                            className="w-8 h-8 rounded-lg border border-slate-200 inline-flex items-center justify-center text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(group)}
                            aria-label={`Excluir grupo ${group.nome}`}
                            className="w-8 h-8 rounded-lg border border-red-200 inline-flex items-center justify-center text-red-600 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal Criar / Editar Grupo */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="group-modal-title"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setModalOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-xl z-10 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 id="group-modal-title" className="font-display text-base font-semibold text-slate-900">
                {editingGroup ? 'Editar Grupo de Ativos' : 'Novo Grupo de Ativos'}
              </h3>
              <button
                type="button"
                aria-label="Fechar modal"
                onClick={() => setModalOpen(false)}
                className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-4">
              {formError && (
                <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800">
                  {formError}
                </div>
              )}

              <div>
                <label htmlFor="group-nome" className="block text-xs font-medium text-slate-700">
                  Nome do Grupo *
                </label>
                <input
                  id="group-nome"
                  type="text"
                  required
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  placeholder="Ex.: Switches, Roteadores, Access Points..."
                  className="mt-1 w-full min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                />
              </div>

              <div>
                <label htmlFor="group-desc" className="block text-xs font-medium text-slate-700">
                  Descrição (opcional)
                </label>
                <textarea
                  id="group-desc"
                  rows={2}
                  value={descricao}
                  onChange={(e) => setDescricao(e.target.value)}
                  placeholder="Breve descrição dos equipamentos deste grupo..."
                  className="mt-1 w-full px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-2">
                  Cor da Badge
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCor(preset)}
                      aria-label={`Selecionar cor ${preset}`}
                      className={`w-7 h-7 rounded-full border-2 cursor-pointer transition-transform ${
                        cor.toLowerCase() === preset
                          ? 'scale-110 border-slate-900 dark:border-white'
                          : 'border-transparent'
                      }`}
                      style={{ backgroundColor: preset }}
                    />
                  ))}
                  <input
                    type="color"
                    aria-label="Cor personalizada"
                    value={cor}
                    onChange={(e) => setCor(e.target.value)}
                    className="w-8 h-7 rounded cursor-pointer border border-slate-300 p-0"
                  />
                </div>
                <div className="mt-3">
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border"
                    style={{
                      backgroundColor: `${cor}1a`,
                      borderColor: `${cor}55`,
                      color: cor,
                    }}
                  >
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: cor }} />
                    <span>{nome.trim() || 'Prévia do Grupo'}</span>
                  </span>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="min-h-[38px] px-4 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[38px] px-5 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-60 cursor-pointer"
                >
                  {saving ? 'Salvando...' : editingGroup ? 'Salvar Alterações' : 'Criar Grupo'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Confirmar Exclusão */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setConfirmDelete(null)}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-md bg-white border border-slate-200 rounded-2xl p-5 shadow-xl z-10 space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Excluir grupo "{confirmDelete.nome}"?
            </h3>
            <p className="text-sm text-slate-600">
              Os <strong>{confirmDelete.ativos_count}</strong> ativo(s) vinculados não serão apagados — eles permanecerão cadastrados como <strong>"Sem grupo"</strong>. Esta ação será registrada no log de auditoria.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleDelete()}
                className="min-h-[36px] px-4 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 cursor-pointer"
              >
                Confirmar Exclusão
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
