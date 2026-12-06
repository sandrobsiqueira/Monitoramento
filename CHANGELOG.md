# Changelog — NetPulse Local

Todas as alterações relevantes deste projeto serão documentadas neste arquivo seguindo o padrão [Versionamento Semântico (SemVer)](https://semver.org/lang/pt-BR/).

## [1.1.0] - Em desenvolvimento

### Planejado / Em andamento
- Novas melhorias e recursos desenvolvidos na branch `v1.1` (merge na `main` somente sob solicitação).

## [1.0.0] - 2026-12-02

### Adicionado
- **Monitoramento real de rede via ICMP (`ping`):** verificação real de conectividade, latência (ms) e perda de pacotes (%) com execução paralela respeitando o intervalo de cada ativo e botão **Verificar Rede Agora**.
- **Telemetria real local e remota:**
  - Coleta real de CPU (%), memória (%), temperatura (°C) e tráfego de rede (Rx/Tx em Kbps/Mbps) para a máquina local (Windows/Linux).
  - Endpoint `POST /api/telemetry/ingest` e gerador atualizado do agente Python (`netpulse_local.py`) com coleta nativa no Windows (sem obrigatoriedade de `psutil`) e detecção automática do IP do servidor na LAN.
- **Envio real de e-mails via SMTP:**
  - Persistência de configuração SMTP no SQLite (`smtp_settings`) com fallback para `.env`.
  - Painel de configuração SMTP na aba **Logs e Banco → Alertas e E-mails**, com preenchimento rápido (Gmail, Outlook/365, Zoho, Yahoo), **Testar Conexão SMTP**, **Enviar Teste**, diagnóstico detalhado de erros e botão **Reenviar**.
  - Alertas em HTML/texto para perda de ping, limiar, recuperação de conectividade e recuperação de senha.
- **Temas Claro e Escuro:** alternância instantânea com persistência em `localStorage`, script anti-flash, gráficos Recharts adaptados e botão com ícone Sol/Lua na barra lateral esquerda.

### Corrigido
- Adicionada dependência `react-is` exigida pelo `recharts`.
- Corrigida aspa acidental no topo de `src/components/LogsView.tsx`.
