# Changelog — NetPulse

Todas as alterações relevantes deste projeto serão documentadas neste arquivo seguindo o padrão [Versionamento Semântico (SemVer)](https://semver.org/lang/pt-BR/).

## [2.0.1] - 2026-12-09

### Adicionado
- **System Monitor (Modo Cliente Full HD sem login):**
  - Novo modo `NETPULSE_MODE=agent` com autenticação automática para loopback/LAN privada, eliminando a tela de login no aplicativo do cliente.
  - Layout dedicado exclusivo do cliente em largura total (`1920×1080`), sem menu lateral esquerdo, com título **System Monitor** e ícone superior direito para abrir/fechar a configuração de **Servidor (Local / Cloud)**.
  - Porta dedicada **`3010`** no `NetPulseAgent.exe` (evitando conflito com a porta `3000` do servidor), abertura maximizada da janela (`--start-maximized`), inicialização minimizada na bandeja do Windows (`--minimized`) após instalação/boot e regras automáticas de Firewall para `TCP 443`, `3000`, `3010`, `8085` (loopback), `UDP 161` e `ICMPv4`.
- **Monitoramento de Disco (`Disk (U/T)`) em Tempo Real:**
  - Coleta de uso de disco via host local, agente remoto e SNMP (`HOST-RESOURCES-MIB`) com persistência não-destrutiva (migração `2005`).
  - Exibição explícita de **`% ocupado`**, **`Total`** e **`Livre`** em formato automático `GB` / `TB` nos cards, chips por partição e painel lateral de detalhes.
- **Gestão e Exclusão Segura no NetPulse Cloud:**
  - Novos endpoints `DELETE /api/cloud/assets/:id`, `DELETE /api/cloud/clients/:id/assets`, `DELETE /api/cloud/clients/:id` (bloqueado com HTTP `409` enquanto houver ativos vinculados) e `DELETE /api/cloud/installations/:id`, todos com auditoria completa.
  - Modal guiado de exclusão de cliente em 2 etapas (apagar ativos vinculados primeiro para liberar a exclusão definitiva do cliente) e exclusão individual/em lote na aba **Equipamentos**.
- **Empacotamento Portátil (`.zip`) e Documentação GitHub:**
  - Scripts `desktop:build` e `agent:build` agora geram automaticamente os pacotes portáteis `.zip` ao lado dos instaladores `.exe`.
  - Novo `README.md` completo documentando arquitetura, modos de execução, segurança, instalação e compilação.

### Corrigido
- **Temperatura da CPU no Cliente (sem Admin / Windows 11 HVCI):** adicionado fallback automático via `Win32_PerfFormattedData_Counters_ThermalZoneInformation`, `MSAcpi_ThermalZoneTemperature` e sensores SuperIO/Placa-mãe quando o LibreHardwareMonitor não expõe sensor MSR direto.
- **Execução Portátil do Cliente:** `NetPulseAgent.exe` fora de `Arquivos de Programas` agora utiliza `<pasta-do-portátil>\data` (evitando conflito de permissão somente leitura em `C:\ProgramData`), e o instalador configura ACL de modificação para `BUILTIN\Users` (`*S-1-5-32-545:(OI)(CI)M`).
- **Contraste do Card de Bateria no Tema Escuro:** corrigidas as classes de fundo e texto para alta legibilidade em modo escuro.

## [2.0.0] - 2026-12-08

### Adicionado
- **Arquitetura Híbrida (Modo Local + NetPulse Cloud Multi-Tenant / CGNAT):**
  - Suporte a `NETPULSE_MODE=local | cloud | hybrid`, preservando integralmente o funcionamento 100% offline do NetPulse Local (Modo A) e habilitando sincronização remota opcional via HTTPS de saída TCP 443 (Modo B, sem IP fixo, sem abertura de portas e sem VPN obrigatória).
  - Estrutura multi-tenant no backend (`cloud_clients`, `cloud_user_clients`, `cloud_installations`, `cloud_activation_codes`, `cloud_agent_credentials`, `cloud_remote_assets`, `cloud_remote_telemetry`, `cloud_remote_incidents`, `cloud_sync_receipts`) com isolamento estrito por cliente e identificação composta `(installation_id, asset_uid)` + `mac_address` (zero conflito entre clientes com faixas IP iguais como `192.168.1.0/24`).
  - Sistema de **Ativação Simplificada por Código Temporário** (`NP-XXXX-XXXX-XXXX`, armazenado apenas como hash SHA-256, uso único, expiração configurável e revogável) que emite credencial individual por agente (`npa_*`) com suporte a rotação e revogação imediata.
  - **NetPulse Agent & Fila Offline Persistente (`sync_outbox`):** envio em lote com controle de duplicidade (`event_uid` + `cloud_sync_receipts`), backoff exponencial, retenção automática, recuperação após reinício e 6 estados explícitos (*Sincronizado*, *Sincronizando*, *Sem conexão com o servidor*, *Falha de autenticação*, *Dados pendentes*, *Agente desativado*).
  - **Nova Área `NetPulse Cloud` na Interface:** Visão Consolidada por cliente, Gestão de Clientes, Instalações & Agentes (com último contato, versão, IP de origem e revogação), Geração de Códigos de Ativação, Permissões Multi-Tenant por usuário, Equipamentos Remotos (filtros por cliente, instalação, grupo, categoria e status + gráfico de telemetria) e Incidentes Remotos.
  - **Nova Aba `Sincronização Cloud (Agente)`** em Configurações do Sistema para ativar, pausar, sincronizar sob demanda ou desconectar o agente local.
  - **Instalador Windows 2.0:** suporte a execução em segundo plano sem abrir janela (`NetPulseLocal.exe --headless`) na inicialização do Windows e etapa opcional de conexão ao NetPulse Cloud (via `cloud-bootstrap.json` descartado automaticamente após ativação), preservando todos os dados locais em atualizações.
  - **App e Instalador Separado do Cliente (`NetPulse-Agent-Setup-2.0.0.exe`) + LibreHardwareMonitor (`v0.9.6`):**
    - Novo pipeline `npm run agent:build` gerando `NetPulse-Agent-Setup-2.0.0.exe` (`NetPulseAgent.exe` + `UninstallNetPulseAgent.exe`) operando fixo em `NETPULSE_MODE=local`.
    - Coletor nativo `NetPulseHardwareProbe.exe` compilado contra a biblioteca oficial `LibreHardwareMonitorLib.dll` (`github.com/LibreHardwareMonitor/LibreHardwareMonitor`) com suporte a servidor loopback (`127.0.0.1:8085`) e fallback CIM nativo.
    - Novo dashboard **Hardware da Máquina** (CPU + núcleos, RAM/Virtual, GPUs/VRAM, Discos/SMART, Placa-mãe/Fans/Voltagens, Rede, Bateria, gráficos em tempo real e tabela pesquisável de todos os sensores), sincronizado automaticamente e acessível também dentro do **NetPulse Cloud** por instalação.
    - Configuração automática no Windows durante a instalação: Tarefa Agendada elevada (`NetPulseClientAgent` com `/RL HIGHEST --headless`) e liberação automática das portas necessárias no Firewall do Windows (`TCP 443`, `UDP 161`, `ICMPv4` saída e `TCP 3000` LAN opcional), com remoção limpa no desinstalador.
  - **Documentação Operacional e Schema PostgreSQL:** guia completo em `docs/NETPULSE_2.0_GUIA_OPERACIONAL.md`, DDL de referência para escala em `docs/sql/cloud-postgres-schema.sql` e preparação arquitetural para VPN futura (`tunnel_provider` / `RemoteTunnelAdapter`).

### Segurança
- **Criptografia AES-256-GCM para Comunidades SNMP:** migração não-destrutiva de `network_assets.snmp_community` para `snmp_community_enc`, removendo a exposição em texto puro nas respostas da API e garantindo que comunidades SNMP nunca sejam transmitidas ao NetPulse Cloud.
- **Rate Limiting e Mascaramento de Segredos:** proteção contra abuso nas rotas de login, recuperação de senha, ativação e sincronização de agentes, cabeçalhos de segurança HTTP, suporte a `trust proxy` e mascaramento automático de tokens/códigos nos logs.

## [1.1.5] - 2026-12-07

### Adicionado
- **Coleta Real de Métricas via SNMP (v1 / v2c):**
  - Cliente SNMP nativo em TypeScript (codificador/decodificador ASN.1 BER sobre UDP sem dependências C++ externas) com suporte a `snmpGet`, `snmpWalk`, `Counter32`, `Gauge32`, `TimeTicks` e `Counter64`.
  - Coleta automática multi-fabricante de **CPU (%)**, **Memória (%)**, **Temperatura (°C)**, **Tráfego de Rede Rx/Tx (Mbps)** (contadores 64-bit com fallback 32-bit) e **Uptime** (`sysUpTime`) integrada ao motor de monitoramento contínuo.
  - Migrações não-destrutivas em `network_assets` (`snmp_enabled`, `snmp_version`, `snmp_community`, `snmp_port`), persistência com mascaramento de `snmp_community` na auditoria e novo endpoint `POST /api/snmp/test`.
  - Seção de configuração SNMP com botão **Testar** em tempo real no modal de **Cadastro/Edição de Ativos**, além de badges de status SNMP e exibição de **Uptime** nos cards do **Monitoramento**.

### Melhorado
- **Abas Dinâmicas por Grupo em Ativos e Monitoramento:**
  - Removidas as abas fixas (`Servidores`, `Switches`, `Periféricos`) nas telas **Ativos** e **Monitoramento**; a barra de abas agora reflete dinamicamente o grupo selecionado no seletor **"Todos os Grupos"** (com ícone colorido e contador de ativos), mantendo o botão **Com Falha** no Monitoramento.

## [1.1.4] - 2026-12-07

### Adicionado
- **Configurações do Sistema — Servidor SMTP e Teste de Envio de E-mail:**
  - Novo item **Configurações do Sistema** (ícone de engrenagem) na barra lateral de navegação para administradores, estruturado em abas iniciando em **Servidor SMTP**.
  - Migrações não-destrutivas em `smtp_settings` adicionando `seguranca` (`TLS`, `SSL`, `NONE`), `remetente_nome` e `senha_criptografada` com criptografia **AES-256-GCM** (nunca armazenando ou retornando a senha em texto puro).
  - Novos endpoints dedicados `GET /api/configuracoes/smtp`, `PUT /api/configuracoes/smtp` e `POST /api/configuracoes/smtp/testar` (com timeout de 10–12s e suporte a testar parâmetros antes ou depois de salvar).
  - Registro obrigatório em `auditoria_logs` (`entidade: "ConfiguracaoSMTP"`, `acao: "CREATE" | "UPDATE"`) com mascaramento automático da senha (`"********"`) e filtro dedicado na aba **Auditoria**.
  - Formulário completo de SMTP (toggle ativar/desativar, presets de provedores, host, porta, segurança, usuário, senha com mostrar/ocultar e preservação automática da senha salva, nome/e-mail remetente) e card dedicado **Testar Envio de E-mail** com feedback visual detalhado de sucesso ou erro técnico.

## [1.1.3] - 2026-12-07

### Adicionado
- **Aplicativo Desktop e Instalador Windows (`.exe`):**
  - Pipeline automatizado (`npm run desktop:build`) que compila o frontend, empacota o backend com runtime Node.js + `better-sqlite3`, gera `NetPulseLocal.exe` (instância única, janela dedicada e bandeja do sistema em PT-BR), `UninstallNetPulse.exe` e o instalador único auto-contido `NetPulse-Local-Setup-1.1.3.exe`.
  - Suporte a `NETPULSE_DATA_DIR`, `NETPULSE_DIST_DIR` e `PORT` no backend para execução empacotada isolada em `%LOCALAPPDATA%\NetPulse Local\data`.
- **Controles de Varredura ARP (Iniciar, Parar Busca e Limpar Tela):**
  - Novos endpoints `POST /api/discovery/stop` (alias `POST /api/arp-scan/parar`) e `POST /api/discovery/clear`.
  - Cancelamento real no backend (`AbortController` + encerramento imediato dos processos `ping` sem processos órfãos), retornando os dispositivos já descobertos até a pausa.
  - Botões **Parar Busca** e **Limpar Tela** posicionados ao lado de **Iniciar Varredura ARP**, mantendo todos os ativos salvos no SQLite intactos ao limpar a tela.
- **Paginação Numerada Responsiva (1, 2, 3...):**
  - Novo componente reutilizável `PaginationBar` aplicado nas abas **Varredura ARP** e **Gestão de Inventário** (desktop e mobile), com contador (*Mostrando X–Y de Z*), seletor de itens por página (`10`, `15`, `25`, `50`, `100`), botões **Anterior/Próxima**, reticências `…` e reset automático ao filtrar ou iniciar nova busca.
- **Seletor Visual de Ícones de Rede para Grupos de Ativos:**
  - Grade visual interativa no modal de **Grupos de Ativos** com 12 ícones dedicados (*Switches*, *Roteadores*, *SD-WAN*, *Access Point*, *Wi-Fi*, *Servidores*, *Desktop*, *Notebooks*, *Monitores*, *Telefone IP*, *Câmeras IP*, *Celulares*) e pré-visualização em tempo real (Ícone + Nome + Cor).
  - Persistência validada do campo `icone` em `POST`/`PUT`/`PATCH /api/groups` com registro completo na auditoria (`auditoria_logs`).
  - Exibição global dos ícones nas badges, seletores e filtros de **Grupos de Ativos**, **Ativos**, **Descoberta ARP & Inventário** e **Monitoramento**.

### Corrigido
- **Sub-rede CIDR para Varredura ARP (`/8` a `/30`):**
  - Corrigida a validação CIDR para aceitar qualquer sub-rede IPv4 válida entre `/8` e `/30` (incluindo detecção real de máscaras locais `< /24`), com varredura inteligente direcionada para faixas amplas (`/8` a `/21`) e persistência da sub-rede personalizada em `localStorage`.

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
