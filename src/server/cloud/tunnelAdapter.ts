/**
 * NetPulse 2.0 — Interface de extensão futura para túneis VPN opcionais
 * (WireGuard, Tailscale ou ZeroTier).
 *
 * Conforme especificação da Etapa 1 (Seção 13), nenhuma VPN é ativada nesta versão.
 * Esta camada garante compatibilidade arquitetural sem alterar o funcionamento
 * independente de monitoramento local e sincronização HTTPS/CGNAT.
 */

export type TunnelProviderType = 'none' | 'wireguard' | 'tailscale' | 'zerotier';

export interface TunnelStatusSnapshot {
  provider: TunnelProviderType;
  enabled: boolean;
  connected: boolean;
  virtual_ip: string | null;
  note: string;
}

export interface RemoteTunnelAdapter {
  readonly provider: TunnelProviderType;
  getStatus(): Promise<TunnelStatusSnapshot>;
  connect(): Promise<TunnelStatusSnapshot>;
  disconnect(): Promise<TunnelStatusSnapshot>;
}

export class NoopTunnelAdapter implements RemoteTunnelAdapter {
  readonly provider: TunnelProviderType = 'none';

  async getStatus(): Promise<TunnelStatusSnapshot> {
    return {
      provider: 'none',
      enabled: false,
      connected: false,
      virtual_ip: null,
      note: 'Acesso via VPN não habilitado nesta etapa. Monitoramento opera via HTTPS de saída.',
    };
  }

  async connect(): Promise<TunnelStatusSnapshot> {
    return this.getStatus();
  }

  async disconnect(): Promise<TunnelStatusSnapshot> {
    return this.getStatus();
  }
}

export function createTunnelAdapter(_provider: TunnelProviderType = 'none'): RemoteTunnelAdapter {
  return new NoopTunnelAdapter();
}
