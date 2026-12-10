import type { Request } from 'express';
import os from 'os';
import type { UserRecord } from '../types/models';

export type NetPulseAppMode = 'server' | 'agent';

export function getAppMode(): NetPulseAppMode {
  const raw = (process.env.NETPULSE_MODE ?? '').trim().toLowerCase();
  return raw === 'agent' ? 'agent' : 'server';
}

export function isAgentMode(): boolean {
  return getAppMode() === 'agent';
}

export function getDefaultPortForMode(): number {
  return isAgentMode() ? 3010 : 3000;
}

export function normalizeClientIp(raw: string | undefined | null): string {
  if (!raw) return '';
  let ip = raw.trim();
  if (ip.includes(',')) {
    ip = ip.split(',')[0].trim();
  }
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice('::ffff:'.length);
  }
  // Remove zone index in IPv6 if present (e.g., fe80::1%eth0)
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  return ip;
}

/**
 * Valida se o IP de origem pertence a:
 * - Loopback: 127.0.0.0/8, ::1, localhost
 * - LAN privada RFC 1918: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
 */
export function isLoopbackOrPrivateLanIp(rawIp: string | undefined | null): boolean {
  const ip = normalizeClientIp(rawIp).toLowerCase();
  if (!ip) return false;
  if (ip === '::1' || ip === 'localhost' || ip === '0:0:0:0:0:0:0:1') {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!ipv4Match) return false;

  const octets = [
    Number(ipv4Match[1]),
    Number(ipv4Match[2]),
    Number(ipv4Match[3]),
    Number(ipv4Match[4]),
  ];
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    return false;
  }

  const [a, b] = octets;
  // Loopback 127.0.0.0/8
  if (a === 127) return true;
  // RFC 1918: 10.0.0.0/8
  if (a === 10) return true;
  // RFC 1918: 172.16.0.0/12 (172.16.0.0 - 172.31.255.255)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // RFC 1918: 192.168.0.0/16
  if (a === 192 && b === 168) return true;

  return false;
}

export function extractRequestClientIp(req: Request): string {
  return normalizeClientIp(req.socket?.remoteAddress || req.ip || '');
}

export function getSyntheticAgentUser(): UserRecord {
  const now = new Date().toISOString();
  return {
    id: 0,
    login_id: 'system-monitor',
    full_name: `System Monitor (${os.hostname()})`,
    email: 'agent@local.lan',
    department: 'Agente Local',
    role: 'admin',
    active: true,
    created_at: now,
    updated_at: now,
  };
}
