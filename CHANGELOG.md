# Changelog — NetPulse Local

Todas as alterações relevantes deste projeto serão documentadas neste arquivo seguindo o padrão [Versionamento Semântico (SemVer)](https://semver.org/lang/pt-BR/).

## [1.1.7] - 2026-12-09

### Adicionado
- **Varredura ARP por Faixa Específica de IPs (Início - Fim):**
  - Nova opção **"Faixa específica de IPs (Início - Fim)"** no seletor de interfaces da tela **Descoberta ARP & Inventário**, com campos lado a lado de **IP Inicial** e **IP Final** e contador dinâmico de hosts que serão verificados.
  - Endpoint `POST /api/discovery/scan` atualizado para suportar `modo: "cidr" | "faixa"`, `ip_inicial`, `ip_final` e notações abreviadas (`192.168.1.10-192.168.1.50` / `192.168.1.10-50`), com validação IPv4, `ip_inicial <= ip_final`, limite seguro de `65.536` hosts e suporte integral ao botão **Parar Busca**.
- **Faixas/Sub-redes Favoritas com Seleção em 1 Clique e Auditoria:**
  - Nova tabela `faixas_varredura_favoritas` no banco SQLite e endpoints REST completos (`GET`, `POST`, `PUT`, `DELETE` em `/api/arp-scan/favoritos` e `/api/discovery/favorites`).
  - Barra de **Faixas Favoritas** na tela de Descoberta ARP para selecionar sub-redes CIDR ou faixas de IP com 1 clique, botão **"Salvar Favorito"** pré-preenchido e modal **"Gerenciar Favoritos"** com edição e exclusão confirmada.
  - Registro automático em `auditoria_logs` (`entidade: "FaixaFavorita"`, ações `CREATE`, `UPDATE`, `DELETE`) com filtro dedicado no painel de **Auditoria**.

## [1.1.6] - 2026-12-09

### Adicionado
- **Motor SNMP Multi-Fabricante Corporativo com Isolamento de Erros por Métrica:**
  - Detecção automática via `sysObjectID` (`1.3.6.1.2.1.1.2.0`) e `sysDescr` (`1.3.6.1.2.1.1.1.0`) + coleta universal MIB-II / IF-MIB (`sysDescr`, `sysObjectID`, `sysUpTime`, `sysName`, `sysLocation`, extração de firmware, interfaces ativas e tráfego 64-bit/32-bit).
  - Suporte nativo e fallbacks validados para **Switches Aruba / HP** (AOS-S/ProCurve `hpSwitchCpuStat`, `hpLocalMemTable`, `hpicfSensorTable`, AOS-CX, FastPath, Comware), **Ruckus / Brocade** (ICX/FastIron com conversão 0.5°C), **Cisco** (IOS/Catalyst/Nexus/Small Business), **Enterasys / Extreme Networks**, **Firewalls FortiGate** (`1.3.6.1.4.1.12356`), **Nobreaks / UPS** (RFC 1628 `UPS-MIB` e APC `PowerNet-MIB`) e **Câmeras IP** (Linux embarcado via `HOST-RESOURCES-MIB` e `UCD-SNMP-MIB`).
- **Ícone Dedicado de Monitoramento SNMP e Coleta na Descoberta ARP:**
  - Botão/ícone dedicado **"Configurar Monitoramento SNMP"** restaurado nas ações de cada linha em **Varredura ARP**, **Gestão de Inventário** e **Cadastro de Ativos**, abrindo o modal diretamente na seção SNMP vinculada ao IP do ativo.
  - Seção de **Configuração SNMP (v1/v2c)** + botão **"Testar e Coletar Métricas via SNMP"** integrados ao modal da **Descoberta ARP & Inventário**, preenchendo automaticamente Nome (`sysName`), Modelo (`sysDescr`), Localização (`sysLocation`) e Firmware.
- **Histórico de Falhas e Interrupções (`logs_falhas_ativos`):**
  - Nova tabela deduplicada `logs_falhas_ativos` registrando quedas, timeouts e falhas SNMP/Cliente com `inicio_falha`, `fim_falha` e `duracao_segundos` calculada automaticamente na recuperação.
  - Novo endpoint `GET /api/logs/falhas` e painel **"Histórico de Falhas e Interrupções"** disponível em **Monitoramento** e **Logs e Banco**, com filtros por ativo, grupo, período, modo, tipo de evento e situação.

### Melhorado / Corrigido
- **Padronização dos 3 Modos de Monitoramento:** Seletor unificado em **Ativos** e **Descoberta ARP** com exatamente `Telemetria Cliente + Ping`, `Telemetria SNMP + Ping` e `Somente Ping`, respeitado estritamente pelo backend e banco de dados (`monitoring_mode`).
- **Card de Monitoramento:** Corrigida a caixa de aviso *"ative o SNMP"* (exibida somente para `Somente Ping`), substituídos rótulos fixos pelo modo real de monitoramento junto à badge do grupo, e adaptação automática de rótulos para **Nobreaks/UPS** (`Carga Saída`, `Bateria` e `Temp. Bat.`).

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
