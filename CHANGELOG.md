# Changelog — NetPulse Local

Todas as alterações relevantes deste projeto serão documentadas neste arquivo seguindo o padrão [Versionamento Semântico (SemVer)](https://semver.org/lang/pt-BR/).

## [1.1.9.8] - 2026-12-26

### Melhorado
- **Painel de Configuração do Cliente Simplificado para VLAN (`src/components/SystemMonitorShell.tsx`):**
  - Removido o campo não utilizado **Token / Chave de Telemetria** da interface **Configuração de Servidor (Local)** do **System Monitor (Cliente)**, reorganizando o formulário em 2 linhas limpas com `Protocolo`, `IP / Hostname`, `Porta` (`3000`), `Intervalo`, **Placa de Rede / IP para Monitoramento (`Detectar`)**, `ID do Ativo` e `Envio contínuo ativo`, preservando compatibilidade total no backend.

## [1.1.9.7] - 2026-12-25

### Adicionado
- **Registro de Retorno da Atividade, Downtime e E-mail SMTP de Normalização (`src/server/db.ts`, `src/server/monitorEngine.ts`, `src/server/emailService.ts`):**
  - Migração não-destrutiva e idempotente **`2006`** adicionando `data_retorno`, `duracao_segundos` e `status_incidente` (`EM_ANDAMENTO` / `RESOLVIDO`) em `logs_falhas_ativos` (com sincronização de `fim_falha` e preservação integral do histórico) e `notificar_normalizacao` (padrão `1`) em `smtp_settings`.
  - Fechamento automático de incidentes abertos (Ping `QUEDA`/`TIMEOUT`, `FALHA_SNMP` e `FALHA_CLIENTE`) ao retornar à operação normal, calculando `duracao_segundos` e disparando exatamente **1 e-mail HTML verde (`#10B981`) + texto** de forma assíncrona (`setImmediate`, não-bloqueante) para ativos em **`Tela + E-mail`** quando SMTP e notificação de normalização estiverem ativos.
  - Atualização das tabelas **Logs e Banco** (`LogsView.tsx`) e **Histórico de Falhas e Interrupções** (`FailureLogsPanel.tsx`) com as colunas **`Retorno da Atividade`** (destaque verde ou badge **`Em andamento`**), **`Duração (Downtime)`** com contador decorrido ao vivo enquanto offline, e exportações **CSV e PDF** completas.
  - Novo checkbox **`Notificar por e-mail quando o ativo retornar (Normalização)`** (marcado por padrão) em **Configurações do Sistema → Servidor SMTP** (`SystemSettingsView.tsx`) e novos testes unitários em `src/server/emailService.test.ts`.

## [1.1.9.6] - 2026-12-25

### Adicionado
- **Auto-Refresh Resiliente & Anti-Cache no Painel NOC (`/painel` — `src/utils/painelNoc.ts`, `src/components/PainelNocView.tsx`, `src/services/api.ts`, `server.ts`):**
  - Substituição do `setInterval` paralelo por `createChainedPollScheduler` com `setTimeout` encadeado de `5s` (`try / catch / finally`), garantindo sobrevivência a erros transitórios e impedindo timers duplicados em `Pausar Coleta`, `Retomar Coleta` e `Verificar Rede Agora`.
  - Anti-cache obrigatório no frontend (`cache: 'no-store'`, `'Cache-Control': 'no-cache'`, `?_t=${Date.now()}`) e no backend (`ETag` desabilitado + `Cache-Control: no-store, no-cache, must-revalidate, max-age=0` e `Pragma: no-cache` em `/api`).
  - Atualização sincronizada ao vivo do **Drawer de Telemetria** (`AssetDetailDrawer.tsx` migrado para `setTimeout` encadeado sem fechar a gaveta) e do **Histórico de Falhas e Interrupções** (`FailureLogsPanel.tsx` em modo silencioso preservando filtros/página).
  - Isolamento de exceções por ativo no coletor em segundo plano (`src/server/monitorEngine.ts`).
- **Resumo Dinâmico por Grupos de Ativos no Card "Ativos Monitorados" (`server.ts`, `src/components/MonitoringView.tsx`, `src/components/PainelNocView.tsx`):**
  - Novo campo `summary.byGroup` (`summarizeAssetsByGroup`) contabilizando todos os ativos cadastrados independentemente do modo de monitoramento (`Somente Ping`, `SNMP + Ping` ou `Cliente + Ping`) e agrupando-os dinamicamente pelos Grupos de Ativos reais (+ `Sem grupo` ao final).
  - Subtítulo responsivo com `flex-wrap` e filtro clicável por grupo diretamente no card em **Monitoramento** e no **Painel `/painel`**.
- **Seleção de Placa de Rede / IP no NetPulse Agente (`src/server/agentForwarder.ts`, `src/components/SystemMonitorShell.tsx`):**
  - Detecção automática de todas as interfaces IPv4 locais (separando **Placas de Rede Físicas** e **Placas Virtuais / VPN** e ignorando loopback/APIPA) com botão **Detectar** no painel **Configuração de Servidor (Local)** do **System Monitor**.
  - Escolha da placa/IP usado para identificação e envio de telemetria ao servidor NetPulse (persistida em `agent-server-config.json` via `network_interface` e `source_ip`, com acompanhamento automático de DHCP na interface selecionada, exibição em **Status do Envio** e fallback automático) + suíte de testes `src/server/agentForwarder.test.ts` e `src/utils/painelNoc.test.ts`.

## [1.1.9.5] - 2026-12-16

### Adicionado
- **Módulo Completo de Backup e Restauração de Dados (`src/server/backupService.ts`, `src/components/SystemBackupPanel.tsx`):**
  - Nova aba/ícone **Backup e Restauração** (`DatabaseBackup`) em **Configurações do Sistema** (ao lado de **Configurações / SMTP**), visível e acessível exclusivamente ao perfil **`Administrador`** (`403 Forbidden` para `Operação` e `Monitoramento`).
  - Endpoints REST dedicados: `GET`/`POST /api/sistema/backup/exportar`, `POST /api/sistema/backup/validar` e `POST /api/sistema/backup/restaurar` (com limite de payload `25 MB` para backups grandes).
  - Exportação portátil em `.json` (`netpulse_backup_YYYYMMDD_HHMMSS.json`) com `metadata` (`schema_version: 2005`) e **checksum SHA-256 canônico**, preservando hashes `scrypt` de usuários e credencial SMTP criptografada sem expor senhas em texto puro, além de seções selecionáveis (`Usuários e Perfis`, `Ativos e Inventário`, `Grupos de Ativos`, `Faixas Favoritas`, `SMTP/Alertas` e opcional `Histórico de Falhas`).
  - Restauração em **transação SQLite atômica** com rollback automático, geração prévia de snapshot de segurança em `.data/backups/pre_restore_YYYYMMDD_HHMMSS.json`, suporte aos modos **`mesclar`** (chaves naturais + remapeamento de `grupo_id`) e **`substituir`** (com confirmação explícita e proteção contra remoção do último `Administrador` ativo).
  - Registro automático em `auditoria_logs` (`entidade: "BackupSistema"`) com filtro dedicado em `AuditLogsPanel.tsx` e suíte de testes `src/server/backupService.test.ts`.

## [1.1.9.4] - 2026-12-16

### Adicionado
- **Barra de Indicadores Reposicionável no Painel NOC (`/painel`):**
  - Novo botão de ícone ao lado de **Tela Cheia (Fullscreen)** em `src/components/PainelNocView.tsx` permitindo alternar a posição da barra de KPIs entre **Esquerda**, **Em cima (Superior)**, **Direita** e **Embaixo (Inferior)** para adaptar o telão a monitores horizontais, ultrawide ou verticais.
  - Adaptação automática entre layout vertical (`lg:w-64`) e layout horizontal compacto (`4 colunas` lado a lado em `top`/`bottom`), com persistência em `localStorage` (`netpulse_painel_dock_position`) e testes unitários em `src/utils/painelNoc.test.ts`.

## [1.1.9.3] - 2026-12-16

### Adicionado
- **Seleção Individual e Cadastro em Lote na Descoberta ARP (`src/components/DiscoveryInventoryView.tsx`, `src/components/BatchRegisterModal.tsx`, `src/utils/batchRegistration.ts`):**
  - Coluna de checkboxes à esquerda na tabela **Dispositivos Descobertos na Rede Local** (e nos cards mobile) com checkbox de cabeçalho em estado `indeterminate` para marcar/desmarcar todos os pendentes da página/filtro atual, desabilitação automática com tooltip `"Já cadastrado no inventário"` para ativos existentes e persistência pela chave MAC/IP durante streaming SSE, paginação e filtro rápido.
  - Barra contextual acima da tabela exibindo contador dinâmico (`N dispositivos selecionados`), botão primário **`Cadastrar Selecionados (N)`** e **`Limpar Seleção`**.
  - Modal **Cadastro em Lote** com lista recolhível de selecionados (nomes automáticos editáveis no padrão `hostname` → `{Fabricante}-{UltimoOcteto}` → `Ativo-{IP}` e botão `×` para remover antes de confirmar), Grupo de Ativos, Localização/Setor opcional, Tipo de Monitoramento (`Somente Ping`, `Telemetria SNMP + Ping` com Versão/Community/Porta e `Telemetria Cliente + Ping`), Tipo de Alerta (`Somente na Tela` ou `Tela + E-mail`) e monitoramento automático.
- **Endpoint Transacional de Cadastro em Lote & Auditoria (`src/server/inventoryService.ts`, `server.ts`):**
  - Novo endpoint `POST /api/ativos/cadastro-lote` (e alias `POST /api/inventory/batch`, restritos a `admin` e `operador`) com transação SQLite atômica, validação/idempotência por MAC/IP retornando `{ cadastrados, ignorados, erros, resumo }`, sondagem inicial em segundo plano e registro em `auditoria_logs` (`operacao: "CADASTRO_LOTE"` com `community` mascarada).
  - Suíte de testes unitários `src/utils/batchRegistration.test.ts` (`54/54` testes aprovados).

## [1.1.9.2] - 2026-12-15

### Adicionado
- **Painel NOC (`/painel`) — Wallboard de Alta Densidade (`src/components/PainelNocView.tsx`, `src/utils/painelNoc.ts`):**
  - Novo item **Painel** na barra lateral (desktop e mobile) abrindo `/painel` em nova aba (`target="_blank"`, `rel="noopener noreferrer"`) sem o menu lateral padrão.
  - Cabeçalho fixo com bloco de marca **NetPulse Local**, título **Monitoramento em Tempo Real** e badge pulsante **"Ao vivo"**.
  - Coluna esquerda fixa com **4 KPIs clicáveis** (`border-l-4`) para filtrar a grade (**Ativos Monitorados**, **Operando Normalmente**, **Em Atenção** com destaque âmbar quando `> 0`, **Offline / Perda de Ping** com destaque vermelho e badge pulsante quando `> 0`), switch de **Tema Claro/Escuro** e **Encerrar Sessão**.
  - Grade multi-colunas responsiva de faixas ultracompactas (`1` linha por ativo com paleta de criticidade NOC, priorização **Falhas no topo**, modo **Tela Cheia / Fullscreen**, seletor de **Colunas `Auto` / `1`–`6`** no rodapé salvo em `localStorage`, seletor de itens por página incluindo **`Todos`** e paginação numerada).
  - Suíte de testes unitários `src/utils/painelNoc.test.ts`.
- **RBAC Completo para Perfil `Monitoramento` e Cookie `HttpOnly` de Sessão (`server.ts`, `src/App.tsx`, `src/services/api.ts`):**
  - Redirecionamento automático do perfil `monitoramento` para `/painel` e bloqueio de todas as demais rotas no frontend.
  - Retorno `403 Forbidden` no backend em todos os endpoints administrativos/escrita para o perfil `monitoramento`, mantendo apenas leitura de ativos, grupos, telemetria e histórico de falhas.
  - Cookie `HttpOnly` (`netpulse_session`, `SameSite=Lax`) e `POST /api/auth/logout` garantindo autenticação transparente em novas abas (`/painel`) e recarregamentos de tela.

### Melhorado / Corrigido
- **Drawer Deslizante de Telemetria (`src/components/AssetDetailDrawer.tsx`):** adicionado fechamento pela tecla **`ESC`**, exibição completa de Grupo, MAC Address, Uptime, Ping/Perda, métricas ao vivo (CPU, Memória, Temperatura, Rede Rx/Tx) e chips resumidos por partição de disco junto às barras `Disk (U/T)`.
- **Contraste no Tema Escuro (`src/components/MonitoringView.tsx`, `src/index.css`):** corrigido o fundo ilegível dos badges verdes de partições de disco (`bg-emerald-50/80` → `bg-emerald-50`) e adicionados overrides dark-mode para tons `-100`, opacidades e bordas `border-l-*`.

## [1.1.9.1] - 2026-12-15

### Adicionado
- **Controle Visual da Coluna `Telemetria` no Monitoramento em Tempo Real:**
  - Nova coluna **`Telemetria`** posicionada entre **`Status`** e **`Ping / Verificado`** na tabela **`Ativos - Monitoramento ICMP`** (e nos cards mobile), permitindo alternar com 1 clique (`Visível` / `Oculta`) quais ativos com telemetria aparecem nos cards de **`Ativos - Telemetria`**.
  - Preferência estritamente visual persistida em `localStorage` (`src/utils/telemetryVisibility.ts` + suíte unitária `src/utils/telemetryVisibility.test.ts`), sem afetar coleta de dados, SNMP, agente remoto, alertas ou banco de dados, acompanhada de contador e botão rápido **`Mostrar todos`**.

### Melhorado / Corrigido
- **Lista Unificada em `Ativos - Monitoramento ICMP`:** incluídos todos os ativos monitorados (Telemetria SNMP/Cliente + Ping e Somente Ping) na tabela compacta de ping ICMP em tempo real, com cabeçalho da primeira coluna atualizado para **`Ativo`**.
- **Títulos e Limpeza Visual no Monitoramento:** títulos das seções renomeados para **`Ativos - Telemetria`** e **`Ativos - Monitoramento ICMP`**; removido o ícone de impressora redundante ao lado do nome de cada ativo.
- **Scripts de Empacotamento Windows (`build-installer.mjs` / `build-agent-installer.mjs`):** suporte seguro a versões de 4 segmentos (`Major.Minor.Patch.Revision`) para `AssemblyVersion`.

## [1.1.9] - 2026-12-10

### Adicionado
- **Motor Nativo Win32 `SendARP` com Controle de Velocidade (Threads):**
  - Novo scanner nativo de alta performance (`scripts/arp_fast_scanner.py` via `ctypes.windll.iphlpapi.SendARP` + `ThreadPoolExecutor` com fallback `.NET P/Invoke SendARP` no Windows e fallback POSIX em Linux), sem dependência de Nmap ou Npcap.
  - Suporte a 3 perfis de concorrência (`leve: 32`, `normal: 64`, `turbo: 128` threads) com cancelamento instantâneo via `threading.Event` e desacoplamento da coleta de banners/SNMP (agora opcional via checkbox desmarcado por padrão).
- **Streaming em Tempo Real via SSE (`POST /api/discovery/scan/stream`):**
  - Novo endpoint `text/event-stream` com keepalive periódico (`15s`) que envia cada ativo descoberto imediatamente (`device`) e atualizações de progresso (`progress`), populando a tabela e a paginação (`1, 2, 3...`) ao vivo sem aguardar o fim da varredura.
- **Parser Inteligente de Sub-rede (CIDR `/8`–`/30` + Máscara Decimal + Faixa de IPs):**
  - Suporte unificado no backend e frontend (`parseSubnetInput` / `ipaddress.IPv4Network(..., strict=False)`) aceitando CIDR (`/8` a `/30`), máscara decimal completa (`192.168.1.0/255.255.255.0`, `10.81.0.0/255.255.240.0` ou campo separado de máscara) e Faixa de IPs.
- **Redesign Compacto da Descoberta ARP & Filtro Instantâneo ao Vivo:**
  - Controle segmentado em pills (`Sub-rede / Máscara` | `Faixa de IPs`), seletor compacto de velocidade (`Leve`/`Normal`/`Turbo`), dropdown compacto de interfaces, linha única de campos e ações (`Iniciar`, `Parar`, `Limpar`, `Salvar Favorito`), barra fina de progresso em tempo real e barra de filtro instantâneo durante o scan por IP/MAC/Fabricante e situação (`Todos`, `Pendentes`, `Cadastrados`, `DHCP`).

### Melhorado / Corrigido
- **SSE em POST Express (`server.ts`):** corrigido encerramento prematuro do stream (`"Conexão de varredura encerrada antes do resultado final."`) substituindo `req.on('close')` por `res.on('close')` com `res.writableEnded`, `setTimeout(0)` e keepalive.
- **Limpeza Visual em Monitoramento e Cadastro de Ativos:** removidos os botões `+ Novo Ativo` redundantes do cabeçalho superior (`src/App.tsx`), mantendo apenas o botão `+ Novo Ativo` alinhado à barra de filtros em **Cadastro de Ativo de Rede** (`src/components/AssetsView.tsx`), além de banner de erro dispensável para exclusões e estado diferenciado para filtros sem resultado.
- **Proteção contra Re-seed Automático (`src/server/db.ts`):** adicionado marcador `initial_assets_seeded` na tabela `schema_migrations` para garantir que ativos de demonstração não sejam recriados após limpeza manual do banco de rede.
- **Empacotamento do Instalador (`scripts/build-installer.mjs`):** incluído `scripts/arp_fast_scanner.py` no pacote distribuído de `NetPulse-Local-Setup-1.1.9.exe`.

## [1.1.8] - 2026-12-09

### Adicionado
- **System Monitor — Aplicativo Cliente Full HD sem Login (`NETPULSE_MODE=agent`, Porta `3010`):**
  - Novo modo de execução `NETPULSE_MODE=agent` com autenticação automática exclusiva para **loopback (`127.0.0.1`, `::1`)** e **LAN privada RFC 1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`)**, eliminando a tela de login no cliente e preservando 100% do fluxo de autenticação no servidor (`NETPULSE_MODE=server`).
  - Layout dedicado **System Monitor** em largura total otimizado para **Full HD (`1920×1080`)**, sem barra lateral, com botão no canto superior direito para abrir/fechar o painel **Configuração de Servidor (Local)** (IP/Hostname, porta `3000`, protocolo HTTP/HTTPS, chave de telemetria, intervalo de envio, botão **"Testar Conexão com o Servidor"** e status em tempo real).
  - Envio contínuo em segundo plano (`src/server/agentForwarder.ts`) de telemetria completa (CPU + núcleos, RAM/Virtual, Temperatura real, GPUs/VRAM, Disco `Disk (U/T)` + partições/SMART, Placa-mãe/Fans/Voltagens, Rede, Bateria e `all_sensors`) com retry silencioso e conciliação automática no servidor por `asset_id`, `mac_address` (atualizando IP em caso de DHCP), `ip_address` e `hostname`.
- **Executável `NetPulseLocalAgent.exe`, LibreHardwareMonitor Embutido, Bandeja e Firewall:**
  - Pipeline automatizado (`npm run agent:build`) que prepara/embute o **LibreHardwareMonitor** em `tools/LibreHardwareMonitor/` com `LibreHardwareMonitor.config` pré-configurado (`127.0.0.1:8085`, modo oculto/bandeja, Celsius e todos os grupos de sensores habilitados) e gera `NetPulseLocalAgent.exe` + `NetPulse-Local-Agent-Setup-1.1.8.exe`.
  - Janela maximizada (`--start-maximized`) ao abrir pelo atalho e suporte à flag `--minimized` para iniciar minimizado na bandeja do Windows no boot/pós-instalação.
  - Tarefa agendada elevada `NetPulse_LibreHardwareMonitor` (`setup-lhm-task.ps1`, `RunLevel = Highest`, sem UAC no boot) iniciada automaticamente ao fim da instalação + **Watchdog integrado** no launcher C# e no backend Node (`src/server/lhmWatchdog.ts`).
  - Script idempotente `scripts/configure-firewall.ps1` criando regras de Entrada e Saída para `TCP 443`, `TCP 3000`, `TCP 3010`, `TCP 8085` (restrito a loopback `127.0.0.1`), `UDP 161` (SNMP) e `ICMPv4` (Ping).
- **Dashboard "Hardware da Máquina":**
  - Novo item **Hardware da Máquina** na barra lateral do servidor exibindo em tempo real **CPU + núcleos**, **RAM / Memória Virtual**, **GPUs / VRAM**, **Discos / SMART**, **Placa-mãe / Fans / Voltagens**, **Rede** e **Bateria**, 3 gráficos ao vivo (janela circular de 60 pontos) e aba pesquisável/paginada **Todos os Sensores (`all_sensors`)** com filtros por categoria e tipo.
  - Endpoint `GET /api/hardware/maquina` com suporte a `?ativo_id=` para inspecionar agentes remotos conectados.
- **Integração com LibreHardwareMonitor (4 camadas) e Monitoramento de Disco (`Disk (U/T)`) + Migração `2005`:**
  - Coleta modular em cascata (HTTP JSON porta `8085` com autodescoberta `127.0.0.1` + LAN local → WMI `root\LibreHardwareMonitor` → `libs/LibreHardwareMonitorLib.dll` via `pythonnet` → fallback `psutil`/nativo) em `src/server/hardwareMonitor.ts` e `hardware_monitor.py`.
  - Coleta padronizada de disco (`disk_percent`, `disk_used_bytes`, `disk_free_bytes`, `disk_total_bytes` e `disk_partitions`) via **Host Local**, **Agente Remoto** e **SNMP (`HOST-RESOURCES-MIB` / `hrStorageFixedDisk`)**.
  - **Migração `2005`** (100% não-destrutiva e idempotente em `schema_migrations`), formatação automática **`GB` / `TB`**, chips por partição nos cards de monitoramento e seção completa de armazenamento no painel lateral de detalhes.

### Corrigido
- Conversão automática de sensores em **Fahrenheit (`°F`) → Celsius (`°C`)** no parser do LibreHardwareMonitor.
- Classificação correta de APUs (ex.: `AMD Ryzen 5 5600GT with Radeon Graphics`) priorizando `SensorId` e `ImageURL` antes de regex por nome de GPU.
- Corrigido overflow `Int32` nas consultas PowerShell de discos maiores que 2 GB (`[math]::Max([int64]0, [int64]($tot - $free))`).
- Corrigida consulta SQLite na conciliação por MAC Address em `monitorEngine.ts` e leitura de histórico remoto em `machineHardwareService.ts`.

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
