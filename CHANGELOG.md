# Changelog — NetPulse Local

Todas as alterações relevantes deste projeto serão documentadas neste arquivo seguindo o padrão [Versionamento Semântico (SemVer)](https://semver.org/lang/pt-BR/).

## [1.1.2] - 2026-12-06

### Adicionado
- **Gestão de Grupos de Ativos de Rede:**
  - Nova tabela `grupos_ativos` e migração não-destrutiva da coluna `grupo_id` (`ON DELETE SET NULL`) em `inventory_assets` e `network_assets`.
  - Nova tela **Grupos de Ativos** no menu lateral com criação, edição, exclusão, contagem de ativos vinculados e cor personalizada da badge.
  - Seleção de grupo nos modais de Descoberta ARP, Inventário e Cadastro de Ativos, exibição com badge colorida e filtro dinâmico por grupo em **Monitoramento**, **Inventário** e **Ativos**.
  - Coluna **Grupo** adicionada aos relatórios exportados em **CSV**, **Excel (`.xlsx`)** e **PDF**.
- **Registro de Auditoria Imutável em Banco de Dados:**
  - Nova tabela `auditoria_logs` (somente inserção e leitura) gravando automaticamente operações `CREATE`, `UPDATE` (com `dados_anteriores` e `dados_novos`) e `DELETE` em `GrupoAtivo` e `Ativo`, incluindo usuário e IP de origem.
  - Novo endpoint somente leitura `GET /api/audit` com paginação e filtros por entidade, ação, período de data e busca.
  - Nova aba **Auditoria** em **Logs e Banco** com resumo das alterações e expansão do Antes/Depois.
- **Rodapé global discreto:** exibindo `© 2026 Desenvolvido por Sandro B. Siqueira` e versão dinâmica do sistema em todas as telas internas (compatível com temas Claro e Escuro).

### Melhorado
- **Seção Ativos:** abertura padrão direta na aba **Cadastro de Ativo de Rede**, exibição das colunas **Grupo** e **MAC Address** (desktop e mobile), campo opcional de MAC no modal e suporte ao parâmetro `grupo_id=none` / `sem_grupo` na API.

## [1.1.1] - 2026-12-06

### Adicionado
- **Módulo de Descoberta de Rede (ARP Scan) e Inventário de Ativos:**
  - Nova tabela `inventory_assets` no SQLite com chave única em `mac_address` e vínculo opcional `network_asset_id` com o monitoramento contínuo.
  - Varredura ARP na sub-rede configurada (`/24` a `/30`) com detecção automática de interfaces locais, resolução automática de **Fabricante (OUI)** (base local + fallback online + detecção de MAC privado/aleatório) e coleta leve de **Modelo/Firmware** via SNMP v2c (`sysDescr`), HTTP e SSH.
  - Conciliação automática por `mac_address`: atualiza `ip_address` em caso de mudança via DHCP (inclusive no monitoramento vinculado) e destaca novos dispositivos como *Pendentes de Cadastro*.
  - Nova seção **Descoberta & Inventário** no menu lateral com abas de *Varredura ARP* e *Gestão de Inventário* (filtros por busca, fabricante, localização e monitoramento).
  - **Módulo de Relatórios Exportáveis:** exportação do inventário filtrado em **CSV**, **Excel (`.xlsx`)** e **PDF** estilizado.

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
