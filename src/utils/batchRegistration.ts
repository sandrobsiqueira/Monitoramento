import type { DiscoveredDevice } from '../types/models';

const GENERIC_VENDOR_PATTERNS = [
  /^desconhecid/i,
  /^unknown/i,
  /^n[aã]o\s+identificad/i,
  /^local/i,
  /^private/i,
  /^generic/i,
  /^outro/i,
  /^-+$/,
];

export function getDiscoveryDeviceKey(
  dev: Pick<DiscoveredDevice, 'mac_address' | 'ip_address'>,
): string {
  const mac = (dev.mac_address ?? '').trim().toUpperCase();
  if (mac) return mac;
  return `IP:${(dev.ip_address ?? '').trim()}`;
}

function sanitizeNameToken(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9-]+/g, '')
    .replace(/^-+|-+$/g, '');
}

export function buildDefaultBatchAssetName(params: {
  hostname?: string | null;
  fabricante?: string | null;
  ip_address: string;
}): string {
  const ip = (params.ip_address ?? '').trim();
  const hostname = (params.hostname ?? '').trim();
  if (hostname && hostname.length >= 2 && hostname !== ip && !/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    return hostname.slice(0, 60);
  }

  const vendorRaw = (params.fabricante ?? '').trim();
  const isGenericVendor =
    !vendorRaw || GENERIC_VENDOR_PATTERNS.some((pattern) => pattern.test(vendorRaw));

  const octets = ip.split('.');
  const lastOctet = octets.length === 4 ? octets[3] : '';

  if (!isGenericVendor && lastOctet) {
    const firstWord = vendorRaw.split(/[\s,/()]+/)[0] ?? '';
    const cleanVendor = sanitizeNameToken(firstWord);
    if (cleanVendor.length >= 2) {
      return `${cleanVendor.slice(0, 24)}-${lastOctet}`;
    }
  }

  return ip ? `Ativo-${ip}` : 'Ativo-Rede';
}

export function computePageSelectionState(
  pageDevices: DiscoveredDevice[],
  selectedKeys: ReadonlySet<string>,
): {
  pendingOnPage: DiscoveredDevice[];
  selectedPendingCount: number;
  allPendingSelected: boolean;
  somePendingSelected: boolean;
} {
  const pendingOnPage = pageDevices.filter((dev) => dev.sync_status === 'pendente');
  let selectedPendingCount = 0;
  for (const dev of pendingOnPage) {
    if (selectedKeys.has(getDiscoveryDeviceKey(dev))) {
      selectedPendingCount += 1;
    }
  }
  return {
    pendingOnPage,
    selectedPendingCount,
    allPendingSelected:
      pendingOnPage.length > 0 && selectedPendingCount === pendingOnPage.length,
    somePendingSelected: selectedPendingCount > 0,
  };
}
