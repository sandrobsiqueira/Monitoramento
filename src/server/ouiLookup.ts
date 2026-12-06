import type { AssetType } from '../types/models';
import { normalizeMacAddress } from '../utils/validation';

// Base OUI local (prefixo de 3 octetos XX:XX:XX -> Fabricante)
// Cobre equipamentos corporativos de rede, servidores, impressoras, câmeras IP e estações comuns no Brasil.
const LOCAL_OUI_DB: Record<string, string> = {
  // Roteadores, Switches e Infraestrutura de Rede
  '00:00:0C': 'Cisco Systems',
  '00:1A:A1': 'Cisco Systems',
  '00:1B:54': 'Cisco Systems',
  '3C:08:F6': 'Cisco Systems',
  'C0:62:6B': 'Cisco Systems',
  'F4:CF:E2': 'Cisco Systems',
  '04:18:D6': 'Ubiquiti Networks',
  '18:E8:29': 'Ubiquiti Networks',
  '24:5A:4C': 'Ubiquiti Networks',
  '44:D9:E7': 'Ubiquiti Networks',
  '68:72:51': 'Ubiquiti Networks',
  '74:83:C2': 'Ubiquiti Networks',
  '78:8A:20': 'Ubiquiti Networks',
  '80:2A:A8': 'Ubiquiti Networks',
  'B4:FB:E4': 'Ubiquiti Networks',
  'DC:9F:DB': 'Ubiquiti Networks',
  'E0:63:DA': 'Ubiquiti Networks',
  'F0:9F:C2': 'Ubiquiti Networks',
  '00:0C:42': 'MikroTik',
  '08:55:31': 'MikroTik',
  '18:FD:74': 'MikroTik',
  '2C:C8:1B': 'MikroTik',
  '48:8F:5A': 'MikroTik',
  '4C:5E:0C': 'MikroTik',
  '64:D1:54': 'MikroTik',
  '6C:3B:6B': 'MikroTik',
  '74:4D:28': 'MikroTik',
  'B8:69:F4': 'MikroTik',
  'C4:AD:34': 'MikroTik',
  'CC:2D:E0': 'MikroTik',
  'D4:01:C3': 'MikroTik',
  'D4:CA:6D': 'MikroTik',
  'DC:2C:6E': 'MikroTik',
  'E4:8D:8C': 'MikroTik',
  '14:CC:20': 'TP-Link',
  '18:A6:F7': 'TP-Link',
  '30:B5:C2': 'TP-Link',
  '50:C7:BF': 'TP-Link',
  '54:AF:97': 'TP-Link',
  '60:32:B1': 'TP-Link',
  '64:70:02': 'TP-Link',
  '70:4F:57': 'TP-Link',
  '84:16:F9': 'TP-Link',
  '90:F6:52': 'TP-Link',
  '98:DA:C4': 'TP-Link',
  'A4:2B:B0': 'TP-Link',
  'AC:84:C6': 'TP-Link',
  'B0:4E:26': 'TP-Link',
  'B0:95:75': 'TP-Link',
  'C0:25:E9': 'TP-Link',
  'C4:E9:84': 'TP-Link',
  'D8:07:B6': 'TP-Link',
  'E4:C3:2A': 'TP-Link',
  'EC:08:6B': 'TP-Link',
  'F4:F2:6D': 'TP-Link',
  '00:1E:58': 'D-Link',
  '1C:7E:E5': 'D-Link',
  '28:10:7B': 'D-Link',
  '34:08:04': 'D-Link',
  '78:54:2E': 'D-Link',
  '90:94:E4': 'D-Link',
  'B8:A3:86': 'D-Link',
  'C8:BE:19': 'D-Link',
  '00:1A:3F': 'Intelbras',
  '14:9B:F3': 'Intelbras',
  '24:05:0F': 'Intelbras',
  '38:72:C0': 'Intelbras',
  '40:3F:8C': 'Intelbras',
  '50:2B:73': 'Intelbras',
  '68:DF:DD': 'Intelbras',
  '70:3A:CB': 'Intelbras',
  '74:C6:3B': 'Intelbras',
  '90:F8:2E': 'Intelbras',
  'B4:B0:24': 'Intelbras',
  'C0:94:AD': 'ZTE / Operadora (Gateway)',
  '20:98:ED': 'Huawei / ZTE',
  '00:E0:FC': 'Huawei',
  '04:BD:70': 'Huawei',
  '20:F3:A3': 'Huawei',
  '28:31:52': 'Huawei',
  '34:6B:D3': 'Huawei',
  '48:46:FB': 'Huawei',
  '54:25:EA': 'Huawei',
  '60:DE:44': 'Huawei',
  '70:72:3C': 'Huawei',
  '80:FB:06': 'Huawei',
  '88:CE:FA': 'Huawei',
  'AC:E2:15': 'Huawei',
  'BC:76:70': 'Huawei',
  'CC:A2:23': 'Huawei',
  'D4:6A:A8': 'Huawei',
  'E0:24:7F': 'Huawei',
  'F4:C7:14': 'Huawei',
  '00:19:C6': 'ZTE',
  '00:22:93': 'ZTE',
  '14:60:80': 'ZTE',
  '2C:95:7F': 'ZTE',
  '34:4B:50': 'ZTE',
  '54:22:F8': 'ZTE',
  '74:A7:8E': 'ZTE',
  '98:F5:37': 'ZTE',
  'C8:64:C7': 'ZTE',
  'D0:15:4A': 'ZTE',
  'F8:ED:A5': 'ZTE',
  '00:09:0F': 'Fortinet',
  '08:5B:0E': 'Fortinet',
  '70:4C:A5': 'Fortinet',
  '90:6C:AC': 'Fortinet',
  '00:0B:86': 'Aruba / HPE',
  '24:DE:C6': 'Aruba / HPE',
  '6C:F3:7F': 'Aruba / HPE',
  '9C:1C:12': 'Aruba / HPE',
  '00:05:85': 'Juniper Networks',
  '28:C0:DA': 'Juniper Networks',
  '50:C5:8D': 'Juniper Networks',
  '00:0F:B5': 'Netgear',
  '20:4E:7F': 'Netgear',
  '28:C6:8E': 'Netgear',
  'A0:21:B7': 'Netgear',
  'C4:04:15': 'Netgear',

  // Servidores, PCs, Notebooks e Placas de Rede
  '00:14:22': 'Dell',
  '14:18:77': 'Dell',
  '18:03:73': 'Dell',
  '18:A9:9B': 'Dell',
  '24:6E:96': 'Dell',
  '34:17:EB': 'Dell',
  '44:A8:42': 'Dell',
  '54:9F:35': 'Dell',
  '78:2B:CB': 'Dell',
  '90:B1:1C': 'Dell',
  'B0:83:FE': 'Dell',
  'D4:BE:D9': 'Dell',
  'F0:1F:AF': 'Dell',
  '00:1B:78': 'HP / Hewlett Packard Enterprise',
  '00:25:B3': 'HP / Hewlett Packard Enterprise',
  '10:60:4B': 'HP / Hewlett Packard Enterprise',
  '2C:41:38': 'HP / Hewlett Packard Enterprise',
  '3C:D9:2B': 'HP / Hewlett Packard Enterprise',
  '6C:3B:E5': 'HP / Hewlett Packard Enterprise',
  '80:C1:6E': 'HP / Hewlett Packard Enterprise',
  '9C:8E:99': 'HP / Hewlett Packard Enterprise',
  'B4:99:BA': 'HP / Hewlett Packard Enterprise',
  'D4:C9:EF': 'HP / Hewlett Packard Enterprise',
  'EC:B1:D7': 'HP / Hewlett Packard Enterprise',
  '00:21:CC': 'Lenovo',
  '28:D2:44': 'Lenovo',
  '50:7B:9D': 'Lenovo',
  '54:EE:75': 'Lenovo',
  '60:D9:C7': 'Lenovo',
  '8C:16:45': 'Lenovo',
  '98:FA:9B': 'Lenovo',
  'C8:5B:76': 'Lenovo',
  'E8:2A:EA': 'Lenovo',
  '00:1B:21': 'Intel Corporate',
  '00:1E:67': 'Intel Corporate',
  '34:13:E8': 'Intel Corporate',
  '34:A6:EF': 'Intel / Realtek Wireless',
  '3C:A9:F4': 'Intel Corporate',
  '48:51:B7': 'Intel Corporate',
  '5C:51:4F': 'Intel Corporate',
  '68:05:CA': 'Intel Corporate',
  '7C:7A:91': 'Intel Corporate',
  '80:86:F2': 'Intel Corporate',
  '8C:8D:28': 'Intel Corporate',
  '9C:B6:D0': 'Intel Corporate',
  'A0:36:9F': 'Intel Corporate',
  'A4:C4:94': 'Intel Corporate',
  'B4:96:91': 'Intel Corporate',
  'D4:3B:04': 'Intel Corporate',
  'E4:B3:18': 'Intel Corporate',
  'F8:63:3F': 'Intel Corporate',
  '00:E0:4C': 'Realtek Semiconductor',
  '1C:BF:CE': 'Realtek Semiconductor',
  '4C:ED:FB': 'ASUSTek Computer',
  '04:D4:C4': 'ASUSTek Computer',
  '1C:87:2C': 'ASUSTek Computer',
  '2C:56:DC': 'ASUSTek Computer',
  '38:D5:47': 'ASUSTek Computer',
  '60:45:CB': 'ASUSTek Computer',
  '74:D0:2B': 'ASUSTek Computer',
  'AC:9E:17': 'ASUSTek Computer',
  'B0:6E:BF': 'ASUSTek Computer',
  'D8:50:E6': 'ASUSTek Computer',
  '00:1D:7D': 'Giga-Byte Technology',
  '1C:1B:0D': 'Giga-Byte Technology',
  '40:8D:5C': 'Giga-Byte Technology',
  '74:D4:35': 'Giga-Byte Technology',
  '94:DE:80': 'Giga-Byte Technology',
  'E0:D5:5E': 'Giga-Byte Technology',
  '00:0C:29': 'VMware',
  '00:50:56': 'VMware',
  '08:00:27': 'Oracle VirtualBox',
  '00:15:5D': 'Microsoft Hyper-V',
  'B8:27:EB': 'Raspberry Pi Foundation',
  'DC:A6:32': 'Raspberry Pi Trading',
  'E4:5F:01': 'Raspberry Pi Trading',
  '28:CD:C1': 'Raspberry Pi Trading',

  // Apple, Samsung, Xiaomi, Motorola
  '00:1C:B3': 'Apple',
  '14:10:9F': 'Apple',
  '28:CF:E9': 'Apple',
  '3C:07:54': 'Apple',
  '58:55:CA': 'Apple',
  '70:56:81': 'Apple',
  '88:66:A5': 'Apple',
  'A4:5E:60': 'Apple',
  'AC:BC:32': 'Apple',
  'BC:52:B7': 'Apple',
  'D0:03:4B': 'Apple',
  'F0:18:98': 'Apple',
  '00:16:32': 'Samsung Electronics',
  '18:3A:2D': 'Samsung Electronics',
  '34:23:BA': 'Samsung Electronics',
  '50:CC:F8': 'Samsung Electronics',
  '78:47:1D': 'Samsung Electronics',
  '94:35:0A': 'Samsung Electronics',
  'AC:5F:3E': 'Samsung Electronics',
  'CC:07:AB': 'Samsung Electronics',
  'E4:58:E7': 'Samsung Electronics',
  '28:E3:1F': 'Xiaomi',
  '34:CE:00': 'Xiaomi',
  '50:64:2B': 'Xiaomi',
  '64:09:80': 'Xiaomi',
  '78:11:DC': 'Xiaomi',
  '98:FA:E3': 'Xiaomi',
  'F8:A4:5F': 'Xiaomi',
  '14:30:C6': 'Motorola Mobility',
  '40:78:6A': 'Motorola Mobility',
  '90:68:C3': 'Motorola Mobility',
  'CC:C3:EA': 'Motorola Mobility',

  // Impressoras, Câmeras IP, NAS e IoT
  '00:00:48': 'Epson',
  '00:26:AB': 'Epson',
  '44:D2:44': 'Epson',
  '64:EB:8C': 'Epson',
  'A4:D7:3C': 'Epson',
  '00:1B:A9': 'Brother Industries',
  '30:05:5C': 'Brother Industries',
  '54:13:79': 'Brother Industries',
  'B4:22:00': 'Brother Industries',
  '00:00:74': 'Ricoh',
  '00:26:73': 'Ricoh',
  '00:1E:8F': 'Canon',
  '18:0C:AC': 'Canon',
  '00:00:85': 'Canon',
  '00:04:00': 'Lexmark',
  '00:21:B7': 'Lexmark',
  '28:57:BE': 'Hikvision',
  '44:19:B6': 'Hikvision',
  '54:C4:15': 'Hikvision',
  '80:7C:62': 'Hikvision',
  'BC:AD:28': 'Hikvision',
  'C0:56:E3': 'Hikvision',
  '14:A7:8B': 'Dahua Technology',
  '3C:EF:8C': 'Dahua Technology',
  '90:02:A9': 'Dahua Technology',
  'A0:BD:1D': 'Dahua Technology',
  '00:11:32': 'Synology NAS',
  '24:5E:BE': 'QNAP Systems',
  '24:0A:C4': 'Espressif (IoT/ESP32)',
  '30:AE:A4': 'Espressif (IoT/ESP32)',
  'A4:CF:12': 'Espressif (IoT/ESP32)',
  'CC:50:E3': 'Espressif (IoT/ESP32)',
};

const onlineVendorCache = new Map<string, string>();

export function isLocallyAdministeredMac(mac: string): boolean {
  const normalized = normalizeMacAddress(mac);
  if (!normalized) return false;
  const firstByte = parseInt(normalized.slice(0, 2), 16);
  // Bit 1 (0x02) indica endereço administrado localmente (comum em MAC aleatório de smartphones/notebooks modernos)
  // Bit 0 (0x01) indica multicast
  return (firstByte & 0x02) !== 0 && (firstByte & 0x01) === 0;
}

export function lookupLocalVendor(mac: string): string | null {
  const normalized = normalizeMacAddress(mac);
  if (!normalized) return null;
  const prefix = normalized.slice(0, 8);
  return LOCAL_OUI_DB[prefix] ?? null;
}

export async function resolveVendorFromMac(
  mac: string,
  allowOnlineFallback = true,
): Promise<string> {
  const normalized = normalizeMacAddress(mac);
  if (!normalized) return 'Desconhecido';

  const localMatch = lookupLocalVendor(normalized);
  if (localMatch) return localMatch;

  const prefix = normalized.slice(0, 8);
  const cached = onlineVendorCache.get(prefix);
  if (cached) return cached;

  if (isLocallyAdministeredMac(normalized)) {
    return 'MAC Privado / Aleatório (Dispositivo Móvel)';
  }

  if (allowOnlineFallback && typeof fetch === 'function') {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1400);
    try {
      const res = await fetch(`https://api.macvendors.com/${encodeURIComponent(prefix)}`, {
        signal: controller.signal,
        headers: { Accept: 'text/plain' },
      });
      if (res.ok) {
        const text = (await res.text()).trim();
        if (text && text.length <= 80 && !/not found|errors/i.test(text)) {
          onlineVendorCache.set(prefix, text);
          return text;
        }
      }
    } catch {
      // Sem internet ou timeout — segue com fallback local sem travar o scan
    } finally {
      clearTimeout(timeout);
    }
  }

  return 'Fabricante Desconhecido';
}

export function suggestAssetType(params: {
  ipAddress: string;
  fabricante: string;
  modelo?: string | null;
  hostname?: string | null;
}): AssetType {
  const haystack = `${params.fabricante} ${params.modelo ?? ''} ${params.hostname ?? ''}`.toLowerCase();

  if (
    /printer|impressora|epson|brother|ricoh|canon|lexmark|hikvision|dahua|camera|c[aâ]mera|ponto|espressif|iot|apple|samsung|xiaomi|motorola|privado/.test(
      haystack,
    )
  ) {
    return 'periferico';
  }

  if (
    /cisco|ubiquiti|mikrotik|tp-link|d-link|intelbras|switch|router|roteador|gateway|fortinet|aruba|juniper|netgear|zte|huawei/.test(
      haystack,
    ) ||
    params.ipAddress.endsWith('.1')
  ) {
    return 'switch';
  }

  return 'servidor';
}
