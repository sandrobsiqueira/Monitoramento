import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileJson,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import type {
  BackupRestoreMode,
  BackupRestoreResponse,
  BackupSectionsSelection,
  BackupValidationResponse,
  NetPulseBackupFile,
} from '../types/models';
import { api } from '../services/api';

interface SystemBackupPanelProps {
  onRestored?: () => Promise<void> | void;
}

const DEFAULT_SECTIONS: BackupSectionsSelection = {
  usuarios: true,
  grupos: true,
  ativos: true,
  favoritos: true,
  smtp: true,
  logs_falhas: false,
};

const SECTION_ITEMS: Array<{
  key: keyof BackupSectionsSelection;
  label: string;
  hint: string;
}> = [
  {
    key: 'usuarios',
    label: 'Usuários e Perfis',
    hint: 'Logins, perfis (Admin/Operação/Monitoramento) e hash original das senhas.',
  },
  {
    key: 'ativos',
    label: 'Ativos e Inventário',
    hint: 'Nome, IP, MAC, setor, grupo, modo SNMP/Cliente/Ping e limiares.',
  },
  {
    key: 'grupos',
    label: 'Grupos de Ativos',
    hint: 'Nome, descrição, cor e ícone de rede configurado.',
  },
  {
    key: 'favoritos',
    label: 'Faixas Favoritas',
    hint: 'Sub-redes CIDR e faixas específicas salvas na Descoberta ARP.',
  },
  {
    key: 'smtp',
    label: 'Configurações SMTP / Alertas',
    hint: 'Host, porta, remetente, criptografia e credencial protegida.',
  },
  {
    key: 'logs_falhas',
    label: 'Histórico de Falhas',
    hint: 'Opcional (desmarcado por padrão para manter o arquivo de migração leve).',
  },
];

export function SystemBackupPanel({ onRestored }: SystemBackupPanelProps) {
  // Bloco 1: Exportação / Backup
  const [sections, setSections] = useState<BackupSectionsSelection>(DEFAULT_SECTIONS);
  const [exporting, setExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Bloco 2: Validação & Restauração
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [parsedBackup, setParsedBackup] = useState<NetPulseBackupFile | null>(null);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<BackupValidationResponse | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const [restoreMode, setRestoreMode] = useState<BackupRestoreMode>('mesclar');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreResult, setRestoreResult] = useState<BackupRestoreResponse | null>(null);

  const selectedCount = Object.values(sections).filter(Boolean).length;

  function toggleSection(key: keyof BackupSectionsSelection) {
    setSections((prev) => ({ ...prev, [key]: !prev[key] }));
    setExportFeedback(null);
  }

  async function handleExportBackup() {
    if (selectedCount === 0) {
      setExportFeedback({
        type: 'error',
        text: 'Selecione pelo menos uma seção para gerar o arquivo de backup.',
      });
      return;
    }

    setExporting(true);
    setExportFeedback(null);
    try {
      const { filename, content } = await api.exportSystemBackup(sections);
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setExportFeedback({
        type: 'success',
        text: `Backup "${filename}" gerado com integridade SHA-256 e baixado com sucesso.`,
      });
    } catch (err: unknown) {
      setExportFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Falha ao gerar o arquivo de backup.',
      });
    } finally {
      setExporting(false);
    }
  }

  function resetSelectedFile() {
    setSelectedFileName(null);
    setParsedBackup(null);
    setValidation(null);
    setFileError(null);
    setRestoreError(null);
    setRestoreResult(null);
    setConfirmReplace(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  async function processBackupFile(file: File) {
    setSelectedFileName(file.name);
    setParsedBackup(null);
    setValidation(null);
    setFileError(null);
    setRestoreError(null);
    setRestoreResult(null);
    setConfirmReplace(false);

    if (!file.name.toLowerCase().endsWith('.json') && file.type !== 'application/json') {
      setFileError('Selecione um arquivo de backup válido no formato .json.');
      return;
    }

    setValidating(true);
    try {
      const text = await file.text();
      let jsonObj: unknown;
      try {
        jsonObj = JSON.parse(text);
      } catch {
        setFileError('O arquivo selecionado não contém um JSON válido.');
        return;
      }

      const res = await api.validateSystemBackup(jsonObj);
      setValidation(res);
      if (res.valido) {
        setParsedBackup(jsonObj as NetPulseBackupFile);
      } else {
        setFileError(res.erro || 'Arquivo de backup inválido ou corrompido.');
      }
    } catch (err: unknown) {
      setFileError(
        err instanceof Error ? err.message : 'Não foi possível validar o arquivo de backup.',
      );
    } finally {
      setValidating(false);
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) {
      void processBackupFile(file);
    }
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void processBackupFile(file);
    }
  }

  async function handleRestoreBackup() {
    if (!parsedBackup || !validation?.valido) return;
    if (restoreMode === 'substituir' && !confirmReplace) {
      setRestoreError('Marque a caixa de confirmação explícita antes de substituir os dados atuais.');
      return;
    }

    setRestoring(true);
    setRestoreError(null);
    setRestoreResult(null);
    try {
      const res = await api.restoreSystemBackup(parsedBackup, restoreMode);
      setRestoreResult(res);
      setConfirmReplace(false);
      if (onRestored) {
        await onRestored();
      }
    } catch (err: unknown) {
      setRestoreError(
        err instanceof Error ? err.message : 'Erro ao executar a restauração do backup.',
      );
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">
      {/* BLOCO 1 — BACKUP DE DADOS */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 text-sky-700 inline-flex items-center justify-center shrink-0">
            <Database className="w-4 h-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Backup de Dados (Exportação Portátil)
            </h2>
            <p className="text-xs text-slate-500">
              Exporte cadastros e configurações em arquivo <code className="font-mono">.json</code> assinado com SHA-256.
            </p>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {exportFeedback && (
            <div
              role="alert"
              className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                exportFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              {exportFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <span className="leading-relaxed">{exportFeedback.text}</span>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-700">
              Selecione o que incluir no backup:
            </p>
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden">
              {SECTION_ITEMS.map((item) => (
                <label
                  key={item.key}
                  className="px-3.5 py-2.5 flex items-start gap-3 hover:bg-slate-50/70 cursor-pointer select-none"
                >
                  <input
                    type="checkbox"
                    checked={sections[item.key]}
                    onChange={() => toggleSection(item.key)}
                    className="mt-0.5 w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500 cursor-pointer"
                  />
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-slate-900 block">
                      {item.label}
                    </span>
                    <span className="text-[11px] text-slate-500 block leading-snug">
                      {item.hint}
                    </span>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 flex items-start gap-2 text-[11px] text-slate-600">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              As senhas dos usuários são exportadas exclusivamente em <strong>hash scrypt</strong> e as credenciais SMTP permanecem criptografadas — nenhuma senha é exposta em texto puro.
            </span>
          </div>

          <div className="pt-1 flex items-center justify-between gap-3">
            <span className="text-[11px] text-slate-500">
              {selectedCount} de {SECTION_ITEMS.length} seções selecionadas
            </span>
            <button
              type="button"
              disabled={exporting || selectedCount === 0}
              onClick={() => void handleExportBackup()}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer shadow-xs"
            >
              {exporting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Gerando Backup...</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" aria-hidden="true" />
                  <span>Fazer Backup Agora</span>
                </>
              )}
            </button>
          </div>
        </div>
      </section>

      {/* BLOCO 2 — RESTAURAÇÃO DE DADOS */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 inline-flex items-center justify-center shrink-0">
            <Upload className="w-4 h-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Restauração de Dados (Migração Rápida)
            </h2>
            <p className="text-xs text-slate-500">
              Valide a integridade do arquivo e restaure em transação atômica com snapshot prévio automático.
            </p>
          </div>
        </div>

        <div className="p-5 space-y-4">
          {/* Área de upload / drag-and-drop */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors cursor-pointer ${
              dragActive
                ? 'border-sky-500 bg-sky-50'
                : 'border-slate-300 bg-slate-50/60 hover:border-sky-400 hover:bg-slate-50'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileChange}
              className="hidden"
              aria-label="Selecionar arquivo de backup JSON"
            />
            {validating ? (
              <div className="flex flex-col items-center gap-2 py-1">
                <Loader2 className="w-6 h-6 text-sky-600 animate-spin" aria-hidden="true" />
                <p className="text-xs font-semibold text-slate-800">
                  Validando estrutura e checksum SHA-256...
                </p>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-1.5">
                <FileJson className="w-7 h-7 text-sky-600" aria-hidden="true" />
                <p className="text-xs font-semibold text-slate-900">
                  {selectedFileName
                    ? `Arquivo selecionado: ${selectedFileName}`
                    : 'Arraste o arquivo de backup .json aqui ou clique para selecionar'}
                </p>
                <p className="text-[11px] text-slate-500">
                  Compatível com arquivos <code className="font-mono">netpulse_backup_*.json</code>
                </p>
              </div>
            )}
          </div>

          {selectedFileName && !validating && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={resetSelectedFile}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Remover arquivo selecionado</span>
              </button>
            </div>
          )}

          {fileError && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-900 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{fileError}</span>
            </div>
          )}

          {/* Card de Pré-Visualização após /validar */}
          {validation?.valido && validation.metadata && validation.resumo && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span>Backup Íntegro (SHA-256 Validado)</span>
                </div>
                <span className="font-mono text-[11px] text-emerald-800">
                  v{validation.metadata.app_version} · DB {validation.metadata.schema_version}
                </span>
              </div>

              <div className="text-[11px] text-emerald-900 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <strong>Gerado em:</strong>{' '}
                  {new Date(validation.metadata.generated_at).toLocaleString('pt-BR')}
                </span>
                <span>
                  <strong>Por:</strong> {validation.metadata.generated_by}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                  <span className="text-[10px] text-slate-500 block">Usuários</span>
                  <span className="font-mono font-bold text-slate-900">
                    {validation.resumo.usuarios}
                  </span>
                </div>
                <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                  <span className="text-[10px] text-slate-500 block">Grupos</span>
                  <span className="font-mono font-bold text-slate-900">
                    {validation.resumo.grupos}
                  </span>
                </div>
                <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                  <span className="text-[10px] text-slate-500 block">Ativos</span>
                  <span className="font-mono font-bold text-slate-900">
                    {validation.resumo.ativos}
                  </span>
                </div>
                <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                  <span className="text-[10px] text-slate-500 block">Faixas Favoritas</span>
                  <span className="font-mono font-bold text-slate-900">
                    {validation.resumo.faixas_favoritas}
                  </span>
                </div>
                <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                  <span className="text-[10px] text-slate-500 block">Config. SMTP</span>
                  <span className="font-semibold text-slate-900">
                    {validation.resumo.possui_smtp ? 'Inclusa' : 'Não inclusa'}
                  </span>
                </div>
                <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                  <span className="text-[10px] text-slate-500 block">Logs de Falhas</span>
                  <span className="font-mono font-bold text-slate-900">
                    {validation.resumo.logs_falhas}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Seletor de Modo de Restauração */}
          {validation?.valido && (
            <div className="space-y-2.5">
              <p className="text-xs font-semibold text-slate-700">Modo de Restauração:</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setRestoreMode('mesclar');
                    setConfirmReplace(false);
                    setRestoreError(null);
                  }}
                  aria-pressed={restoreMode === 'mesclar'}
                  className={`text-left rounded-xl border p-3 transition-all cursor-pointer ${
                    restoreMode === 'mesclar'
                      ? 'border-sky-500 bg-sky-50 ring-1 ring-sky-500/30'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <p className="text-xs font-semibold text-slate-900">
                    Mesclar com dados atuais
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 leading-snug">
                    Recomendado: mantém cadastros existentes, insere novos e atualiza conflitos por chaves naturais.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setRestoreMode('substituir');
                    setRestoreError(null);
                  }}
                  aria-pressed={restoreMode === 'substituir'}
                  className={`text-left rounded-xl border p-3 transition-all cursor-pointer ${
                    restoreMode === 'substituir'
                      ? 'border-red-400 bg-red-50 ring-1 ring-red-500/30'
                      : 'border-slate-200 bg-white hover:border-red-300'
                  }`}
                >
                  <p className="text-xs font-semibold text-red-700">Substituir tudo</p>
                  <p className="mt-0.5 text-[11px] text-slate-500 leading-snug">
                    Limpa as tabelas presentes no backup e aplica exatamente o estado salvo no arquivo.
                  </p>
                </button>
              </div>

              {restoreMode === 'substituir' && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2">
                  <div className="flex items-start gap-2 text-xs text-amber-900">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      <strong>Atenção:</strong> o modo <strong>Substituir tudo</strong> removerá os cadastros atuais das seções incluídas no arquivo antes de restaurar (um snapshot automático de segurança será salvo em <code className="font-mono">backups/pre_restore_*.json</code>).
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-amber-900 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={confirmReplace}
                      onChange={(e) => {
                        setConfirmReplace(e.target.checked);
                        setRestoreError(null);
                      }}
                      className="w-4 h-4 rounded border-amber-400 text-red-600 focus:ring-red-500 cursor-pointer"
                    />
                    <span>Confirmo que desejo substituir os dados atuais por este backup</span>
                  </label>
                </div>
              )}
            </div>
          )}

          {restoreError && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-900 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{restoreError}</span>
            </div>
          )}

          {restoreResult && (
            <div
              role="status"
              className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 space-y-2 text-xs text-emerald-900"
            >
              <div className="flex items-start gap-2 font-semibold">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{restoreResult.mensagem}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[11px] font-mono">
                <span>
                  Usuários: +{restoreResult.detalhes.usuarios.inseridos} / ~
                  {restoreResult.detalhes.usuarios.atualizados}
                </span>
                <span>
                  Grupos: +{restoreResult.detalhes.grupos.inseridos} / ~
                  {restoreResult.detalhes.grupos.atualizados}
                </span>
                <span>
                  Ativos: +{restoreResult.detalhes.ativos.inseridos} / ~
                  {restoreResult.detalhes.ativos.atualizados}
                </span>
                <span>
                  Favoritos: +{restoreResult.detalhes.faixas_favoritas.inseridos} / ~
                  {restoreResult.detalhes.faixas_favoritas.atualizados}
                </span>
                <span>
                  SMTP: +{restoreResult.detalhes.smtp.inseridos} / ~
                  {restoreResult.detalhes.smtp.atualizados}
                </span>
                <span>
                  Falhas: +{restoreResult.detalhes.logs_falhas.inseridos}
                </span>
              </div>
              <p className="text-[11px] text-emerald-800">
                Snapshot automático salvo antes da restauração:{' '}
                <code className="font-mono">{restoreResult.pre_restore_backup}</code>
              </p>
            </div>
          )}

          <div className="pt-1 flex justify-end">
            <button
              type="button"
              disabled={
                restoring ||
                !validation?.valido ||
                !parsedBackup ||
                (restoreMode === 'substituir' && !confirmReplace)
              }
              onClick={() => void handleRestoreBackup()}
              className={`min-h-[40px] px-4 py-2 rounded-lg text-white text-xs font-semibold disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer shadow-xs ${
                restoreMode === 'substituir'
                  ? 'bg-red-600 hover:bg-red-700'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {restoring ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Restaurando...</span>
                </>
              ) : (
                <>
                  <RotateCcw className="w-4 h-4" aria-hidden="true" />
                  <span>Restaurar Backup</span>
                </>
              )}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
