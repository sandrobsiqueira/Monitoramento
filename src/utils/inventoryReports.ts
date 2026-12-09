import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import type { InventoryAsset } from '../types/models';
import { assetTypeLabel, escapeCsvCell, statusLabel } from './validation';

function formatInventoryStatus(asset: InventoryAsset): string {
  if (!asset.status_monitoramento) {
    return 'Somente Inventário';
  }
  if (asset.monitoring_status) {
    return `Monitorado (${statusLabel(asset.monitoring_status)})`;
  }
  return 'Monitorado';
}

function formatDateBr(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR');
}

function buildRows(assets: InventoryAsset[]) {
  return assets.map((asset) => ({
    Nome: asset.nome,
    Grupo: asset.grupo?.nome || 'Sem grupo',
    IP: asset.ip_address,
    'MAC Address': asset.mac_address,
    Fabricante: asset.fabricante,
    Modelo: asset.modelo || '—',
    Localização: asset.localizacao || '—',
    Firmware: asset.firmware || '—',
    Tipo: assetTypeLabel(asset.asset_type),
    Status: formatInventoryStatus(asset),
    'Última Verificação': formatDateBr(asset.ultima_verificacao),
  }));
}

export function exportInventoryCsv(assets: InventoryAsset[]): void {
  const rows = buildRows(assets);
  const headers = [
    'Nome',
    'Grupo',
    'IP',
    'MAC Address',
    'Fabricante',
    'Modelo',
    'Localização',
    'Firmware',
    'Tipo',
    'Status',
    'Última Verificação',
  ] as const;

  const csvLines = [
    headers.map((h) => escapeCsvCell(h)).join(';'),
    ...rows.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(';')),
  ].join('\n');

  const blob = new Blob([`\uFEFF${csvLines}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `netpulse_inventario_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportInventoryExcel(assets: InventoryAsset[]): void {
  const rows = buildRows(assets);
  const worksheet = XLSX.utils.json_to_sheet(rows);
  worksheet['!cols'] = [
    { wch: 24 }, // Nome
    { wch: 18 }, // Grupo
    { wch: 16 }, // IP
    { wch: 20 }, // MAC
    { wch: 24 }, // Fabricante
    { wch: 24 }, // Modelo
    { wch: 22 }, // Localização
    { wch: 20 }, // Firmware
    { wch: 18 }, // Tipo
    { wch: 24 }, // Status
    { wch: 20 }, // Última Verificação
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Inventário de Ativos');
  XLSX.writeFile(
    workbook,
    `netpulse_inventario_${new Date().toISOString().slice(0, 10)}.xlsx`,
  );
}

export function exportInventoryPdf(assets: InventoryAsset[], filterDescription?: string): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const generatedAt = new Date().toLocaleString('pt-BR');
  const monitoredCount = assets.filter((a) => a.status_monitoramento).length;
  const onlineCount = assets.filter((a) => a.monitoring_status === 'online').length;

  // Cabeçalho corporativo
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, 297, 26, 'F');
  doc.setTextColor(56, 189, 248);
  doc.setFontSize(9);
  doc.text('NETPULSE LOCAL — RELATÓRIO DE INVENTÁRIO DE REDE', 14, 10);
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.text('Inventário de Ativos Descobertos e Monitorados', 14, 18);

  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(`Gerado em: ${generatedAt}`, 283, 10, { align: 'right' });
  doc.text(
    `Total: ${assets.length} ativos  |  Monitorados: ${monitoredCount}  |  Online: ${onlineCount}`,
    283,
    18,
    { align: 'right' },
  );

  let startY = 32;
  if (filterDescription) {
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`Filtros aplicados: ${filterDescription}`, 14, 31);
    startY = 36;
  }

  autoTable(doc, {
    startY,
    head: [
      [
        'Nome',
        'Grupo',
        'IP',
        'MAC Address',
        'Fabricante',
        'Modelo',
        'Localização',
        'Firmware',
        'Status',
      ],
    ],
    body: assets.map((a) => [
      a.nome,
      a.grupo?.nome || 'Sem grupo',
      a.ip_address,
      a.mac_address,
      a.fabricante,
      a.modelo || '—',
      a.localizacao || '—',
      a.firmware || '—',
      formatInventoryStatus(a),
    ]),
    styles: {
      fontSize: 8,
      cellPadding: 2.5,
      textColor: [15, 23, 42],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: [2, 132, 199],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    margin: { left: 14, right: 14 },
    didDrawPage: (data) => {
      const pageCount = doc.getNumberOfPages();
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `NetPulse Local — Página ${data.pageNumber} de ${pageCount}`,
        283,
        204,
        { align: 'right' },
      );
    },
  });

  doc.save(`netpulse_inventario_${new Date().toISOString().slice(0, 10)}.pdf`);
}
