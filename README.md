# NetPulse Local — Monitoramento de Ativos de Rede, Inventário & System Monitor

**Versão Atual:** `v1.1.9.8`  
**Autor:** Sandro B. Siqueira

O **NetPulse Local** é uma plataforma completa, independente e de baixa latência para monitoramento de ativos de rede em tempo real, painel NOC (Wallboard) de alta densidade com barra de indicadores reposicionável, descoberta ARP ultrarrápida com streaming ao vivo e cadastro em lote, inventário com grupos/ícones, telemetria SNMP multi-fabricante, alertas e **notificações SMTP de normalização com downtime**, **Backup e Restauração portáteis com integridade SHA-256**, auditoria imutável e monitoramento profundo de hardware via **LibreHardwareMonitor** — distribuído em dois aplicativos Windows auto-contidos:

1. **NetPulse Local — Servidor (`NetPulse-Local-Setup-1.1.9.8.exe`, porta `3000`)**: painel administrativo completo com autenticação, monitoramento multi-ativos, **Painel NOC (`/painel`)**, descoberta ARP nativa `SendARP` com SSE e **Cadastro em Lote**, inventário, grupos, **Retorno da Atividade + Downtime + SMTP de Normalização**, **Backup/Restauração portátil**, logs de falhas, auditoria e dashboard **Hardware da Máquina**.
2. **System Monitor — Agente Cliente (`NetPulse-Local-Agent-Setup-1.1.9.8.exe`, porta `3010`)**: aplicativo cliente otimizado para Full HD (`1920×1080`) sem tela de login, com **painel de servidor simplificado para VLAN** e **seleção de placa de rede/IP local**, **LibreHardwareMonitor embutido em modo silencioso** e envio contínuo de telemetria para o servidor NetPulse (porta `3000`).

---

## Novidades da Versão `1.1.9.8`

### Painel de Configuração do Cliente Simplificado para VLAN (`SystemMonitorShell.tsx`)
- **Interface mais limpa no System Monitor (Cliente):** removido o campo opcional **Token / Chave de Telemetria** da tela **Configuração de Servidor (Local)**, organizando o formulário em 2 linhas objetivas (`Protocolo`, `IP / Hostname do Servidor NetPulse`, `Porta`, `Intervalo de Envio`, `Placa de Rede / IP para Monitoramento` com botão `Detectar`, `ID do Ativo` e `Envio contínuo ativo`).
- **Zero Regressão:** suporte de backend a `TELEMETRY_API_KEY` via `.env` e todas as funcionalidades da `v1.1.9.7` permanecem intactas.

---

## Resumo da Versão `1.1.9.7`

### Retorno da Atividade, Downtime Automático & E-mail SMTP de Normalização
- **Migração Não-Destrutiva `2006` (`src/server/db.ts`, `src/server/backupService.ts`):**
  - Adiciona de forma idempotente as colunas `data_retorno`, `duracao_segundos` e `status_incidente` (`EM_ANDAMENTO` / `RESOLVIDO`) em `logs_falhas_ativos` (mantendo `fim_falha` sincronizado e todo o histórico preservado) e `notificar_normalizacao` (padrão `1`) em `smtp_settings`.
- **Coletor & Disparo SMTP Assíncrono (`src/server/monitorEngine.ts`, `src/server/emailService.ts`):**
  - Deduplica incidentes abertos na queda (`QUEDA`/`TIMEOUT`, `FALHA_SNMP`, `FALHA_CLIENTE`) e, ao normalizar, fecha o incidente gravando `data_retorno`, `duracao_segundos` e `status_incidente = 'RESOLVIDO'`.
  - Dispara exatamente **1 e-mail HTML verde (`#10B981`) + texto** de forma assíncrona (`setImmediate`, sem travar o coletor nem `/painel`) apenas ao fechar um incidente aberto, respeitando SMTP ativo, opção de normalização habilitada e ativo em **`Tela + E-mail`**:
    - Assunto: `[NetPulse Local] NORMALIZADO: {Nome do Ativo} ({IP}) voltou a operar`
    - Corpo completo com Status, Ativo, IP, Grupo / Setor, Início da Falha, Retorno da Atividade, Tempo Total Fora do Ar (Downtime) e Motivo da Falha Anterior.
- **Telas Logs e Banco, Histórico de Falhas, Exportações CSV/PDF & Aba SMTP (`FailureLogsPanel.tsx`, `LogsView.tsx`, `SystemSettingsView.tsx`):**
  - Colunas atualizadas com **`Retorno da Atividade`** (data/hora em verde ou badge **`Em andamento`**) e **`Duração (Downtime)`** com contador decorrido ao vivo enquanto offline.
  - Exportações **CSV e PDF** em **Histórico de Falhas** e **Logs e Banco** já incluindo `Retorno da Atividade` e `Duração (Downtime)`.
  - Nova opção **`Notificar por e-mail quando o ativo retornar (Normalização)`** marcada por padrão em **Configurações do Sistema → Servidor SMTP**.

---

## Resumo da Versão `1.1.9.6`

### 1. Auto-Refresh Resiliente & Anti-Cache no Painel NOC (`/painel`)
- **Ciclo `setTimeout` Encadeado (5s) sem Timers Duplicados (`src/utils/painelNoc.ts`, `src/components/PainelNocView.tsx`, `src/App.tsx`):**
  - Substituído o `setInterval` paralelo por `createChainedPollScheduler`, agendando o próximo ciclo de 5 segundos somente após o término da requisição atual dentro de `try / catch / finally`, preservando todos os filtros, busca, página, colunas e posição da barra.
  - **`Pausar Coleta` / `Retomar Coleta`** disponível para todos os perfis no `/painel` (incluindo `monitoramento`, mantendo RBAC intacto), alternando o indicador entre **`Ao vivo`** e **`Pausado`** e executando busca imediata ao retomar.
  - **`Verificar Rede Agora`** executa atualização imediata sem duplicar timers; o **Drawer de Telemetria (`AssetDetailDrawer.tsx`)** e o **Histórico de Falhas (`FailureLogsPanel.tsx`)** atualizam automaticamente sem fechar nem resetar filtros.
- **Anti-Cache Obrigatório (Frontend + Backend — `src/services/api.ts`, `server.ts`, `src/server/monitorEngine.ts`):**
  - Requisições de monitoramento enviam `cache: 'no-store'`, headers `'Cache-Control': 'no-cache'` / `'Pragma': 'no-cache'` e query string `?_t=${Date.now()}`.
  - Backend Express desabilita `ETag` e aplica `Cache-Control: no-store, no-cache, must-revalidate, max-age=0`, `Pragma: no-cache` e `Expires: 0` em `/api`, com isolamento de exceções por ativo no worker contínuo (`runMonitoringTick`).

### 2. Card "Ativos Monitorados" com Resumo Dinâmico por Grupos de Ativos
- **Contabilização Real de Todos os Ativos (`server.ts`, `src/components/MonitoringView.tsx`, `src/components/PainelNocView.tsx`):**
  - Substituída a classificação fixa (`serv. / sw. / perif.`) pelo campo dinâmico `summary.byGroup` (`summarizeAssetsByGroup`), contabilizando **todos os ativos cadastrados** independentemente do modo de monitoramento (`Somente Ping`, `Telemetria SNMP + Ping` ou `Telemetria Cliente + Ping`).
  - Exibe dinamicamente todos os **Grupos de Ativos** com ao menos `1` ativo (e `Sem grupo` ao final quando aplicável), com layout responsivo `flex-wrap` e **clique direto para filtrar a grade** pelo grupo selecionado.

### 3. Seleção de Placa de Rede / IP no NetPulse Agente (`System Monitor`)
- **Detecção de Interfaces Locais (`GET /api/agent/config`):** identifica e lista automaticamente todas as placas de rede IPv4 locais, separando **Placas de Rede Físicas** primeiro e **Placas Virtuais / VPN** em seguida (ignorando loopback e APIPA `169.254.x.x`), com botão **Detectar** no painel **Configuração de Servidor (Local)** para recarregar interfaces sem reiniciar o agente.
- **Escolha do IP de Monitoramento (`PUT /api/agent/config`, `POST /api/agent/test-connection`):** permite escolher exatamente qual placa de rede/IP (ou modo **Automático**) será enviada ao servidor NetPulse para conciliação do ativo, salvando `network_interface` e `source_ip` em `agent-server-config.json` (com suporte opcional às variáveis `NETPULSE_AGENT_INTERFACE` e `NETPULSE_AGENT_SOURCE_IP`).
- **Acompanhamento de DHCP & Status ao Vivo:** caso a interface escolhida receba um novo IP via DHCP, o agente acompanha automaticamente o endereço da placa selecionada e exibe a interface ativa diretamente no card **Status do Envio** do **System Monitor** (`src/server/agentForwarder.ts`, `src/components/SystemMonitorShell.tsx` e suíte `src/server/agentForwarder.test.ts`).

---

## Resumo da Versão `1.1.9.5`

### Backup e Restauração de Dados Portáteis (Exclusivo `Administrador`)
- **Nova Aba "Backup e Restauração" em Configurações do Sistema:** posicionada diretamente ao lado de **Configurações / SMTP** (`DatabaseBackup`), oculta para perfis que não sejam `Administrador` e protegida no backend com `403 Forbidden`.
- **Exportação Portátil com Integridade SHA-256 (`GET` / `POST /api/sistema/backup/exportar`):**
  - Gera arquivo `netpulse_backup_YYYYMMDD_HHMMSS.json` com `metadata` (versão do app, migração `2005`, data ISO, autor e **checksum SHA-256 canônico**) e seções selecionáveis: **Usuários e Perfis** (preservando o hash `scrypt` original sem expor senhas em texto puro), **Ativos e Inventário** (vínculo portátil por nome de grupo), **Grupos de Ativos**, **Faixas Favoritas**, **Configurações SMTP** (credencial criptografada) e opcionalmente **Histórico de Falhas** (desmarcado por padrão).
- **Validação & Pré-Visualização (`POST /api/sistema/backup/validar`):** valida estrutura JSON, compatibilidade de versão e checksum **SHA-256** antes da restauração, exibindo totais encontrados no card de pré-visualização.
- **Restauração Transacional Atômica (`POST /api/sistema/backup/restaurar`):**
  - Cria automaticamente um snapshot de segurança em `.data/backups/pre_restore_YYYYMMDD_HHMMSS.json` antes de qualquer alteração.
  - Executa tudo em **transação SQLite atômica** (com rollback completo em caso de erro), suportando os modos **`Mesclar com dados atuais`** (chaves naturais + remapeamento de `grupo_id`) e **`Substituir tudo`** (com confirmação explícita e trava garantindo pelo menos 1 `Administrador` ativo).
- **Auditoria & Testes:** operações registradas na entidade **`BackupSistema`** em `auditoria_logs` (com filtro dedicado na aba **Auditoria**) + suíte unitária `src/server/backupService.test.ts`.

---

## Resumo da Versão `1.1.9.4`

### Barra de Indicadores Reposicionável no Painel NOC (`/painel`)
- **Ícone Seletor de Posição (4 Posições):** novo botão compacto ao lado do ícone de **Tela Cheia (Fullscreen)** no Painel NOC (`PanelLeft`, `PanelTop`, `PanelRight`, `PanelBottom`), permitindo posicionar a barra de indicadores em qualquer borda da tela conforme a orientação do monitor (landscape, ultrawide ou vertical):
  - **Esquerda (`left` — padrão):** coluna lateral fixa à esquerda com os 4 KPIs empilhados + Tema e Encerrar Sessão.
  - **Em cima (`top`):** barra horizontal compacta com os 4 KPIs lado a lado (`4 colunas`) no topo, liberando 100% da largura da tela para a grade de ativos.
  - **Direita (`right`):** coluna lateral fixa à direita.
  - **Embaixo (`bottom`):** barra horizontal fixa na base da tela com os 4 KPIs lado a lado, destacando a grade de ativos no topo em largura total.
- **Persistência por Monitor:** a preferência escolhida é salva automaticamente em `localStorage` (`netpulse_painel_dock_position`), preservada em recarregamentos (`F5`) e validada na suíte unitária (`src/utils/painelNoc.test.ts`).

---

## Resumo da Versão `1.1.9.3`

### Seleção Individual e Cadastro em Lote na Descoberta ARP & Inventário
- **Coluna de Checkboxes & Persistência de Seleção:** nova coluna de seleção à esquerda da tabela **Dispositivos Descobertos na Rede Local** (e nos cards mobile) com checkbox no cabeçalho em estado `indeterminate` para marcar/desmarcar todos os dispositivos **pendentes** da página/filtro atual. Dispositivos já cadastrados exibem o checkbox desabilitado (`"Já cadastrado no inventário"`), e a seleção é preservada pela chave MAC/IP durante streaming SSE, paginação numerada e filtro rápido ao vivo.
- **Barra Contextual de Ação em Lote:** exibida automaticamente acima da tabela ao selecionar `1` ou mais dispositivos pendentes, com contador dinâmico (`N dispositivos selecionados`), botão primário **`Cadastrar Selecionados (N)`** e botão **`Limpar Seleção`**.
- **Modal de Cadastro em Lote (`src/components/BatchRegisterModal.tsx`):**
  - Resumo recolhível dos selecionados com nomes automáticos editáveis (`hostname` → `{Fabricante}-{UltimoOcteto}` → `Ativo-{IP}`) e botão `×` para remover itens antes de confirmar.
  - Aplicação em lote de **Grupo de Ativos**, **Localização / Setor** (opcional), **Tipo de Monitoramento** (`Somente Ping`, `Telemetria SNMP + Ping` com campos de Versão `v2c`/`v1`, Community e Porta `161`, ou `Telemetria Cliente + Ping`), **Tipo de Alerta** (`Somente na Tela` ou `Tela + E-mail`) e checkbox **`Ativar monitoramento automático`** (marcado por padrão).
  - Feedback pós-cadastro com atualização imediata dos itens para **`Já no Inventário`** e recarga dos contadores.
- **Endpoint Transacional & Auditoria (`POST /api/ativos/cadastro-lote` / `POST /api/inventory/batch`):**
  - Inserção atômica via transação SQLite (`db.transaction`) com validação e idempotência por MAC/IP (ignorando duplicados sem falhar o lote inteiro e retornando `cadastrados`, `ignorados`, `erros` e `resumo`).
  - Registro consolidado na tabela `auditoria_logs` (`operacao: "CADASTRO_LOTE"`, quantidade criada, IPs/MACs inseridos e `community` mascarada) + suíte de testes unitários (`src/utils/batchRegistration.test.ts`).

---

## Resumo da Versão `1.1.9.2`

### 1. Novo Painel NOC (`/painel`) — Wallboard de Alta Densidade
- **Item "Painel" na Sidebar:** adicionado no menu lateral (desktop e mobile), abrindo `/painel` em nova aba (`target="_blank"`, `rel="noopener noreferrer"`), totalmente sem o menu lateral padrão.
- **Sessão Segura via Cookie `HttpOnly` (`netpulse_session`):** permite abrir `/painel` em nova aba e recarregar o telão (`F5`) mantendo a sessão autenticada sem expor tokens em `localStorage`, com encerramento imediato via `POST /api/auth/logout`.
- **RBAC Estrito para Perfil `Monitoramento`:** redirecionamento automático para `/painel` no login, bloqueio de qualquer outra rota no frontend e retorno `403 Forbidden` no backend em endpoints administrativos e de escrita, liberando exclusivamente leitura de ativos, grupos, telemetria e histórico de falhas.
- **Layout NOC Completo (Tema Claro e Escuro):**
  - Cabeçalho fixo com marca **NetPulse Local** alinhada à coluna de KPIs e indicador pulsante **"Ao vivo"**.
  - Coluna esquerda fixa com **4 KPIs clicáveis** (`Ativos Monitorados`, `Operando Normalmente`, `Em Atenção` com destaque âmbar quando `> 0`, `Offline / Perda de Ping` com destaque vermelho + badge pulsante quando `> 0`), switch de tema e **Encerrar Sessão**.
  - Grade multi-colunas de faixas ultracompactas (`1` linha por ativo com paleta NOC, `OFFLINE` em destaque, priorização de falhas no topo, **Tela Cheia / Fullscreen**, seletor de **Colunas `Auto` / `1`–`6`** no rodapé e paginação com opção **`Todos`**).
- **Drawer Deslizante de Telemetria Aprimorado:** fechamento via tecla **`ESC`**, sem redimensionar a grade ao fundo, exibindo Status, IP, MAC, Grupo, Setor, Uptime, Ping/Perda, CPU, Memória, Temperatura, Rede (Rx/Tx), **Disco `Disk (U/T)`** com chips por partição e gráficos ao vivo.

### 2. Correção de Contraste no Tema Escuro
- Corrigida a legibilidade dos badges verdes de partições de disco (`bg-emerald-50`) e reforçados os overrides de tema escuro (`bg-emerald-50/80`, `bg-emerald-100`, `bg-sky-50/60`, `bg-sky-100`, `bg-red-100` e `border-l-*`) em `src/index.css`.

---

## Resumo da Versão `1.1.9.1`

### Melhorias no Painel de Monitoramento em Tempo Real
- **Lista Unificada em `Ativos - Monitoramento ICMP`:** todos os ativos monitorados — incluindo ativos com **Telemetria (SNMP / Cliente) + Ping** e **Somente Ping** — agora também aparecem na tabela compacta **`Ativos - Monitoramento ICMP`**, exibindo status e latência de ping de forma padronizada.
- **Coluna `Telemetria` (Controle Visual em Tempo Real):** adicionada entre **Status** e **Ping / Verificado** (e nos cards mobile) com botão seletor **`Visível` / `Oculta`** para escolher quais ativos aparecem na seção superior **`Ativos - Telemetria`**. A ocultação é estritamente visual (persistida no navegador via `localStorage`) e **não interrompe coleta, SNMP, agente, alertas nem altera configurações do banco**, com contador e botão rápido **`Mostrar todos`** quando houver itens ocultos.
- **Títulos e Limpeza Visual:** títulos renomeados para **`Ativos - Telemetria`** e **`Ativos - Monitoramento ICMP`**, primeira coluna ajustada para **`Ativo`** e removido o ícone de impressora redundante ao lado do nome dos equipamentos (já identificado pelo ícone do grupo).
- **Empacotamento 4-Part SemVer:** scripts de geração de instaladores atualizados para formatar `AssemblyVersion` corretamente em versões de 4 segmentos (`Major.Minor.Patch.Revision`).

---

## Resumo da Versão `1.1.9`

### 1. Motor de Varredura ARP Ultrarrápido (`Win32 SendARP` + SSE em Tempo Real)
- **API Nativa `SendARP` (`iphlpapi.dll`):** novo motor embutido (`scripts/arp_fast_scanner.py` via `ctypes` + `ThreadPoolExecutor` com fallback nativo `.NET P/Invoke SendARP` no Windows e fallback POSIX `/proc/net/arp` em Linux), sem exigir instalação de Nmap ou Npcap.
- **Controle Dinâmico de Velocidade (Threads):** seleção rápida entre 3 perfis de concorrência diretamente na tela de busca:
  - **Leve (`32` threads):** ideal para redes sensíveis ou estações com poucos recursos.
  - **Normal (`64` threads — padrão):** equilíbrio entre velocidade e uso de rede.
  - **Turbo (`128` threads):** máxima agilidade em redes amplas (`/20`, `/16`).
- **Desacoplamento de Coletas Pesadas:** a fase rápida executa exclusivamente `ARP (IP + MAC)` → `Resolução OUI local em memória` → `Conciliação instantânea no SQLite (Já cadastrado / DHCP / Pendente)`, deixando a coleta opcional de banners HTTP/SSH/SNMP atrás de um checkbox discreto (desmarcado por padrão) ou via botão de ação SNMP por linha.
- **Cancelamento Instantâneo:** *flag* `threading.Event` verificada antes de cada IP na fila, encerrando a varredura imediatamente ao clicar em **Parar** sem deixar processos órfãos.

### 2. Streaming Progressivo ao Vivo (`POST /api/discovery/scan/stream` via SSE)
- Novo endpoint **Server-Sent Events (`text/event-stream`)** com keepalive periódico (`15s`) e detecção segura de desconexão do cliente (`res.on('close')`), enviando cada ativo encontrado assim que responde na rede junto a eventos de progresso (`verificados`, `total`, `encontrados`, `percentual`).
- Preenchimento progressivo da tabela e da paginação numerada (`1, 2, 3...`) enquanto a busca ainda está em andamento, permitindo filtrar e cadastrar ativos sem aguardar o fim da varredura.

### 3. Parser Inteligente de Sub-rede (CIDR `/8`–`/30`, Máscara Decimal e Faixa de IPs)
- Validação unificada no backend e frontend (`parseSubnetInput` / `ipaddress.IPv4Network(..., strict=False)`) aceitando de forma transparente:
  - **Notação CIDR (`/8` a `/30`):** ex. `192.168.1.0/24`, `10.81.0.0/20`.
  - **Máscara de Sub-rede Completa (Decimal):** ex. `192.168.1.0/255.255.255.0`, `10.81.0.0/255.255.240.0` ou informada separadamente no campo de máscara.
  - **Faixa Específica de IPs:** `IP Inicial` até `IP Final` (ex. `192.168.1.1` até `192.168.1.50`).

### 4. Redesign Compacto da Descoberta ARP & Filtro Instantâneo ao Vivo
- **Cabeçalho Limpo em Pills (`Segmented Control`):** alternância compacta entre `[ Sub-rede / Máscara ]` e `[ Faixa de IPs ]`, acompanhada do seletor de velocidade (`Leve`/`Normal`/`Turbo`), dropdown compacto de **Interfaces Detectadas** e barra de **Favoritos** exibida apenas quando houver favoritos salvos.
- **Linha Única de Campos e Ações:** inputs alinhados horizontalmente aos botões `Iniciar`, `Parar`, `Limpar` e ícone estrela `Salvar Favorito`, além de barra de progresso fina em tempo real (`Verificados / Total / Encontrados`).
- **Filtro Rápido Durante a Busca:** barra instantânea acima da tabela de descoberta para filtrar ao vivo por **IP, MAC ou Fabricante** e chips de situação (**Todos**, **Pendentes**, **Cadastrados**, **IP alterado / DHCP**).

### 5. Limpeza de Interface & Estabilidade de Banco de Dados
- **Monitoramento e Cadastro de Ativo de Rede:** removidos os botões duplicados `+ Novo Ativo` do cabeçalho superior, deixando o layout mais limpo com um único botão `+ Novo Ativo` ao lado da barra de filtros em **Cadastro de Ativo de Rede**.
- **Feedback na Listagem de Ativos:** adicionado banner dispensável de erro para falhas de exclusão e diferenciação clara entre lista vazia e filtro sem correspondências (com botão rápido **Limpar Filtros**).
- **Proteção contra Re-seed Indesejado (`schema_migrations`):** adicionado marcador `initial_assets_seeded` em `src/server/db.ts` para impedir que ativos de demonstração sejam recriados automaticamente após o usuário limpar o banco de rede.

---

## Resumo da Versão `1.1.8`

### 1. System Monitor (`NETPULSE_MODE=agent`, Porta `3010`) — Modo Cliente Full HD sem Login
- **Autenticação Automática Segura:** quando executado com `NETPULSE_MODE=agent`, o cliente elimina a tela de login e autentica automaticamente requisições provenientes de **loopback (`127.0.0.1`, `::1`)** e **LAN privada RFC 1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`)**. O servidor (`NETPULSE_MODE=server`) mantém integralmente o fluxo normal de login.
- **Layout Exclusivo Full HD (`1920×1080`):** interface em largura total sem menu lateral esquerdo, cabeçalho **System Monitor**, indicador ao vivo de status da conexão com o servidor e botão no canto superior direito para abrir/fechar o painel **Configuração de Servidor (Local)** (IP/Hostname, porta `3000`, protocolo HTTP/HTTPS, chave `x-telemetry-key`, intervalo de envio, botão **Testar Conexão com o Servidor** e **Salvar Configurações**).
- **Envio Contínuo e Resiliente:** coleta em segundo plano e envia periodicamente ao endpoint `POST /api/telemetry/ingest` do servidor NetPulse todas as métricas da máquina (CPU + núcleos, RAM/Virtual, temperatura real, GPUs/VRAM, **Disco `Disk (U/T)` + partições/SMART**, Placa-mãe/Fans/Voltagens, Rede, Bateria e `all_sensors`), com retry silencioso e conciliação automática no servidor por `asset_id`, `mac_address` (com atualização automática de IP DHCP), `ip_address` e `hostname`.

### 2. Executável `NetPulseLocalAgent.exe`, LibreHardwareMonitor Embutido, Bandeja e Firewall
- **LibreHardwareMonitor Embutido (`tools/LibreHardwareMonitor/`):** o script `npm run agent:build` baixa/copia os binários oficiais do LibreHardwareMonitor e grava automaticamente `LibreHardwareMonitor.config` pré-configurado para rodar oculto na bandeja com Web Server ativo em **`127.0.0.1:8085`**, temperatura em **Celsius (`°C`)** e todos os sensores habilitados.
- **Execução Silenciosa Elevada (Sem UAC no Boot):** o instalador do cliente cria e inicia automaticamente a Tarefa Agendada do Windows **`NetPulse_LibreHardwareMonitor`** (`scripts/setup-lhm-task.ps1`, `RunLevel = Highest`, gatilhos `AtStartup` + `AtLogOn`).
- **Watchdog Integrado:** tanto o launcher nativo (`NetPulseLocalAgent.exe`) quanto o backend (`src/server/lhmWatchdog.ts`) monitoram continuamente `127.0.0.1:8085/data.json` e reiniciam o LibreHardwareMonitor silenciosamente caso pare, mantendo fallback seguro para WMI/`psutil`.
- **Janela Maximizada e Bandeja (System Tray):** abre maximizado (`--start-maximized`) pelo atalho e suporta `--minimized` para iniciar na bandeja no boot/pós-instalação com menu de contexto (*Abrir System Monitor*, *Configurar Servidor Local*, *Iniciar Sensores*, *Aplicar Regras de Firewall*, *Sair*).
- **Regras Automáticas de Firewall do Windows (`scripts/configure-firewall.ps1`):** criação idempotente (Entrada e Saída) liberando:
  - `TCP 443` (HTTPS Servidor NetPulse)
  - `TCP 3000` (Servidor NetPulse Local)
  - `TCP 3010` (`NetPulseLocalAgent.exe` — System Monitor)
  - `TCP 8085` restrito a **loopback (`127.0.0.1`)** (LibreHardwareMonitor)
  - `UDP 161` (SNMP)
  - `ICMPv4` (Ping)

### 3. Dashboard "Hardware da Máquina"
- Novo item **Hardware da Máquina** na barra lateral do servidor exibindo em tempo real:
  - **CPU + Núcleos** (uso total e por núcleo, temperatura real, clock atual/máximo e consumo em Watts).
  - **RAM & Memória Virtual** (barras separadas de RAM física e Pagefile/Swap + módulos/velocidade).
  - **GPUs & VRAM** (carga, temperatura, VRAM usada/total, clock, ventoinha e consumo).
  - **Discos & SMART** (`Disk (U/T)` em `GB`/`TB`, leitura/escrita `MB/s`, temperatura SMART/NVMe e saúde `%`).
  - **Placa-mãe, Ventoinhas (Fans) & Voltagens**.
  - **Interfaces de Rede** (IP, MAC, velocidade do link e Download/Upload ao vivo) e **Bateria**.
- **3 Gráficos em Tempo Real (Recharts, 60 pontos):** CPU/RAM (%), Temperaturas (CPU/GPU/Discos em °C) e Rede (Mbps) / Disco (MB/s).
- **Aba "Todos os Sensores":** tabela pesquisável e paginada com filtros rápidos por Categoria e Tipo de Sensor.
- Suporte a `?ativo_id=` na rota `GET /api/hardware/maquina` para visualizar a telemetria completa recebida de agentes remotos.

### 4. Monitoramento de Disco (`Disk (U/T)`) em Tempo Real & Migração `2005`
- **Coleta Unificada nas 3 Origens:** Host Local (`psutil`/WMI), Agente Remoto (`NetPulseLocalAgent.exe` / `netpulse_local.py --agent`) e SNMP (`HOST-RESOURCES-MIB` filtrando exclusivamente `hrStorageFixedDisk` `1.3.6.1.2.1.25.2.1.4`).
- **Migração `2005` Não-Destrutiva e Idempotente:** adiciona `disk_percent`, `disk_used_bytes`, `disk_free_bytes`, `disk_total_bytes`, `disk_partitions_json` e `telemetry_source_hw` preservando todos os dados existentes.
- **Formatação Automática `GB` / `TB`:** valores `< 1024 GB` em `GB` e `>= 1024 GB` em `TB`, exibidos nos cards de monitoramento (com `% ocupado`, `Total`, `Livre` e chips por partição) e no painel lateral de detalhes do ativo.

### 5. Correções de Telemetria Incluídas na `1.1.8`
- Conversão automática de temperaturas em **Fahrenheit (`°F`) → Celsius (`°C`)** no parser do LibreHardwareMonitor.
- Classificação correta de APUs (ex.: `AMD Ryzen 5 5600GT with Radeon Graphics`) como **CPU** (priorizando `SensorId` e `ImageURL`).
- Correção de overflow `Int32` nas consultas PowerShell de discos maiores que `2 GB`.
- Autodescoberta da porta `8085` do LibreHardwareMonitor em `127.0.0.1` e IPs IPv4 locais.

---

## Principais Recursos do NetPulse Local
- **Monitoramento em Tempo Real:** Ping ICMP, Telemetria Cliente + Ping, SNMP v1/v2c multi-fabricante (Aruba/HP, Ruckus/Brocade, Cisco, Enterasys/Extreme, FortiGate, Nobreaks/UPS RFC 1628/APC e Câmeras IP), lista unificada em **Ativos - Monitoramento ICMP** e controle visual individual da coluna **Telemetria** (`Visível`/`Oculta`) sem afetar a coleta.
- **Painel NOC / Wallboard (`/painel`):** Visão de alta densidade sem menu lateral, 4 KPIs clicáveis em barra reposicionável (**Esquerda**, **Em cima**, **Direita** ou **Embaixo**, salva em `localStorage`), faixas horizontais ultracompactas em 1 a 6 colunas (`Auto` ou fixas no rodapé), cores de alarme NOC, modo Tela Cheia (`Fullscreen`), priorização de falhas no topo e Drawer deslizante de telemetria (`ESC`).
- **Dashboard Hardware da Máquina & Agente Cliente (`System Monitor`):** Leitura profunda de sensores via **LibreHardwareMonitor** embutido em modo silencioso (CPU/núcleos, temperatura real em °C, RAM/Virtual, GPUs/VRAM, Discos `Disk (U/T)` + SMART, Placa-mãe/Fans/Voltagens, Rede e Bateria) com envio contínuo na porta `3010` → servidor `3000`.
- **Descoberta ARP & Inventário:** Motor nativo Win32 `SendARP` com streaming ao vivo (SSE), perfis de velocidade (`Leve 32`, `Normal 64`, `Turbo 128`), varredura por CIDR (`/8` a `/30`), Máscara Decimal (`255.255.240.0`) ou Faixa Específica de IPs (Início–Fim), Faixas Favoritas em 1 clique, filtro instantâneo durante a busca, botões Iniciar/Parar/Limpar, paginação numerada, identificação OUI de fabricante, coleta SNMP no cadastro e exportações **CSV/Excel** e **PDF**.
- **Grupos de Ativos & Ações em Massa:** Grade visual de ícones de rede, filtros dinâmicos por grupo e operações em lote.
- **Alertas SMTP, Falhas e Auditoria:** Configuração de servidor SMTP com senha criptografada (`AES-256-GCM`) e teste de envio, histórico deduplicado `logs_falhas_ativos` e trilha imutável `auditoria_logs`.

---

## Controle de Acesso (RBAC)

| Perfil (`role`) | Acesso no Frontend | Permissões no Backend (API) |
| --- | --- | --- |
| **Administração (`admin`)** | Acesso total (todas as telas + abertura do `/painel` em nova aba). | Leitura e escrita em todos os endpoints, gestão de usuários e configurações SMTP. |
| **Operação (`operador`)** | Monitoramento, Hardware, Ativos, Descoberta ARP & Inventário, Grupos, Logs e `/painel`. | Gestão de ativos, grupos, descoberta ARP, monitoramento, testes SNMP e leitura de logs/auditoria (`403` em gestão de usuários e escrita de SMTP). |
| **Monitoramento (`monitoramento`)** | **Exclusivo ao Painel NOC (`/painel`)** — redirecionado automaticamente no login e bloqueado nas demais rotas. | Somente leitura de ativos (`GET /api/assets`), grupos (`GET /api/groups`), snapshot/telemetria (`GET /api/monitoring/*`) e histórico de falhas (`GET /api/logs`, `GET /api/logs/falhas`). Todos os endpoints administrativos e de escrita retornam **`403 Forbidden`**. |

---

## Principais Rotas & Endpoints da API

| Área | Endpoints Principais |
| --- | --- |
| **Autenticação & Sessão** | `GET /api/auth/status`, `POST /api/auth/login` (define cookie `HttpOnly`), `GET /api/auth/me`, `POST /api/auth/logout`, `GET /api/auth/agent-session` |
| **Monitoramento & Painel NOC** | `GET /api/monitoring/snapshot`, `GET /api/monitoring/assets/:id/history`, `POST /api/monitoring/check-all`, `POST /api/monitoring/engine`, `GET /api/logs/falhas` |
| **Ativos, Grupos & SNMP** | `GET/POST/PUT/DELETE /api/assets`, `GET/POST/PUT/DELETE /api/groups`, `POST /api/snmp/test` |
| **Descoberta ARP & Inventário** | `POST /api/discovery/scan/stream` (SSE), `POST /api/discovery/scan`, `POST /api/arp-scan/parar`, `GET/POST/PUT/DELETE /api/arp-scan/favoritos`, `POST /api/ativos/cadastro-lote`, `GET/POST/PUT/DELETE /api/inventory` |
| **Hardware & Agente Cliente** | `GET /api/hardware/maquina`, `POST /api/telemetry/ingest`, `GET/PUT /api/agent/config`, `POST /api/agent/test-connection` |
| **SMTP, Backup & Auditoria** | `GET/PUT /api/configuracoes/smtp`, `POST /api/configuracoes/smtp/testar`, `GET/POST /api/sistema/backup/exportar`, `POST /api/sistema/backup/validar`, `POST /api/sistema/backup/restaurar`, `GET /api/audit` |

---

## Como Executar (Desenvolvimento)

### 1. Instalar dependências
```powershell
npm.cmd install
```

### 2. Iniciar o Servidor NetPulse Local (porta `3000`)
```powershell
npm.cmd run dev
```
- Painel Administrativo: `http://localhost:3000`
- Painel NOC (Wallboard): `http://localhost:3000/painel` (ou pelo item **Painel** na barra lateral)

### 3. Iniciar o Cliente System Monitor (`NETPULSE_MODE=agent`, porta `3010`)
```powershell
npm.cmd run dev:agent
```
Acesse `http://localhost:3010` (abre diretamente no System Monitor Full HD sem login).

### 4. Validar Lint, Build e Testes Automatizados
```powershell
npm.cmd run lint
npm.cmd run build
npx.cmd tsx --test src/utils/validation.test.ts src/utils/telemetryVisibility.test.ts src/utils/painelNoc.test.ts src/utils/batchRegistration.test.ts src/server/agentForwarder.test.ts src/server/agentMode.test.ts src/server/authLogic.test.ts src/server/backupService.test.ts src/server/emailService.test.ts src/server/networkProbe.test.ts src/server/snmpClient.test.ts
```

---

## Como Gerar os Instaladores Windows (`1.1.9.8`)

### Instalador do Servidor / Desktop (`NetPulse-Local-Setup-1.1.9.8.exe`)
```powershell
npm.cmd run desktop:build
```

### Instalador do Cliente System Monitor (`NetPulse-Local-Agent-Setup-1.1.9.8.exe` + LibreHardwareMonitor embutido)
```powershell
npm.cmd run agent:build
```

Os artefatos são gerados em `release/`:
- `release/NetPulse-Local-Setup-1.1.9.8.exe`
- `release/NetPulse-Local-Agent-Setup-1.1.9.8.exe`
- `release/NetPulse-Local-Portable/`
- `release/NetPulse-Local-Agent-Portable/`

---

## Validação Rápida (Agente `3010` → Servidor `3000`)

```powershell
# Verificar tarefa agendada elevada do LibreHardwareMonitor (após instalar o cliente)
Get-ScheduledTask -TaskName "NetPulse_LibreHardwareMonitor"

# Verificar Web Server do LibreHardwareMonitor em loopback
Invoke-WebRequest -Uri "http://127.0.0.1:8085/data.json" -UseBasicParsing -TimeoutSec 3

# Testar envio de telemetria do System Monitor (3010) para o Servidor NetPulse (3000)
Invoke-RestMethod -Method POST -Uri "http://127.0.0.1:3010/api/agent/test-connection" `
  -ContentType "application/json" `
  -Body '{"protocol":"http","server_host":"127.0.0.1","server_port":3000}'
```

---

## Créditos
© 2026 Desenvolvido por **Sandro B. Siqueira**.
