# NetPulse 2.0 — Plataforma Híbrida de Monitoramento de Redes e Hardware

![Versão](https://img.shields.io/badge/vers%C3%A3o-2.0.1-0284c7?style=flat-square)
![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-WAL%20%2B%20AES--256--GCM-003B57?style=flat-square&logo=sqlite&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-Installer%20%2B%20Portable-0078D6?style=flat-square&logo=windows&logoColor=white)

O **NetPulse** é uma plataforma profissional e híbrida de monitoramento de infraestrutura de TI, redes locais e máquinas remotas. Combina operação **100% offline em rede local (Modo A)** com **sincronização remota segura via HTTPS compatível com CGNAT (Modo B)**, **servidor central multi-tenant (NetPulse Cloud)** e um aplicativo cliente dedicado (**System Monitor**) com **LibreHardwareMonitor** integrado.

---

## Arquitetura Geral

```mermaid
flowchart LR
  subgraph LAN["Rede Local do Cliente (NAT / CGNAT — sem IP fixo e sem abrir portas)"]
    PC["System Monitor / NetPulse Agent\n(Porta local 3010 · LibreHardwareMonitor v0.9.6)"]
    DEV["Servidores · Switches · Periféricos\n(ICMP · SNMP v1/v2c · ARP)"]
    Q[("SQLite Local\n+ Fila sync_outbox")]
    PC <--> DEV
    PC <--> Q
  end

  subgraph CLOUD["NetPulse Cloud / Servidor Central (Porta 3000 ou HTTPS 443)"]
    API["API Multi-Tenant + Ativação\n(Hash SHA-256 · Rate Limit · RBAC)"]
    DB[("SQLite / PostgreSQL\nIsolamento por Cliente")]
    UI["Dashboard Central\n(Clientes · Instalações · Ativos · Incidentes)"]
    API <--> DB
    UI <--> API
  end

  PC -- "HTTPS saída TCP 443\n(ou HTTP LAN privada)" --> API
```

### Modos de Execução (`NETPULSE_MODE`)

| Modo | Aplicação | Login | Porta Padrão | Uso Recomendado |
|---|---|---|---|---|
| `local` | NetPulse Local | Sim (RBAC) | `3000` | Monitoramento local 100% offline com sincronização Cloud opcional |
| `cloud` | NetPulse Cloud | Sim (RBAC) | `3000` / `443` | Servidor central / VPS recebendo múltiplos clientes (multi-tenant) |
| `hybrid` *(padrão)* | NetPulse Completo | Sim (RBAC) | `3000` | Servidor unificado com monitoramento local + painel NetPulse Cloud |
| `agent` | **System Monitor (Cliente)** | **Não (acesso direto)** | `3010` | App dedicado no PC/servidor do cliente com LibreHardwareMonitor e envio ao servidor |

---

## Principais Funcionalidades

### 1. Monitoramento Local em Tempo Real (Modo A — Offline First)
- **ICMP (Ping real):** latência em ms, perda de pacotes, histórico e registro automático de incidentes e recuperações.
- **SNMP v1 / v2c nativo em TypeScript:** coleta real de CPU, memória, temperatura, tráfego de rede (64-bit/32-bit), uptime e uso de disco (`HOST-RESOURCES-MIB`) sem dependências C++ externas.
- **Monitoramento de Disco (`Disk (U/T)`):** exibição clara de `% ocupado`, capacidade **Total** e espaço **Livre** (formatação automática em `GB` / `TB`), chips por partição e gráfico histórico no painel lateral.
- **Descoberta ARP & Inventário:** varredura de sub-redes `/8` a `/30` com detecção de fabricante (OUI), coleta de modelo/firmware, controles de **Parar Busca / Limpar Tela**, conciliação por MAC Address e exportação em **CSV, Excel (`.xlsx`) e PDF**.
- **Grupos de Ativos, RBAC, SMTP e Auditoria:** grupos com ícones e cores, 3 níveis de acesso, alertas por tela e e-mail SMTP (com teste integrado) e trilha de auditoria imutável (`CREATE / UPDATE / DELETE`).

### 2. NetPulse Cloud — Monitoramento Central Multi-Tenant (Modo B — CGNAT Ready)
- **Zero VPN e zero redirecionamento de portas:** o agente sempre inicia a conexão de saída via **HTTPS (TCP 443)** — funciona atrás de CGNAT e NAT residencial.
- **Isolamento multi-tenant no backend:** clientes distintos podem utilizar a mesma faixa IP (ex.: `192.168.1.0/24`) sem conflito, identificados por `(installation_id, asset_uid)` e `mac_address`.
- **Ativação simplificada por código temporário (`NP-XXXX-XXXX-XXXX`):** uso único, validade configurável, armazenado apenas como hash SHA-256, emitindo credencial individual (`npa_*`) revogável a qualquer momento.
- **Fila offline persistente (`sync_outbox`):** sobrevive a quedas de internet e reinicializações com backoff exponencial e deduplicação (`event_uid`).
- **Gestão segura de clientes e ativos:** criação, edição, exclusão individual ou em lote de ativos remotos e **modal guiado de exclusão de cliente** (bloqueado com HTTP `409` enquanto existirem ativos vinculados).
- **Inspeção remota de hardware:** acesso ao dashboard completo de sensores LibreHardwareMonitor de cada instalação conectada.

### 3. System Monitor — Aplicativo Dedicado do Cliente (`NetPulseAgent.exe`)
- **Interface Full HD (`1920×1080`) sem menu lateral e sem tela de login:** todas as métricas (CPU + núcleos, temperatura, RAM + bateria, GPU/VRAM, Armazenamento com `% ocupado · Total · Livre`, gráficos em tempo real, Placa-mãe/Ventoinhas, Interfaces de Rede e tabela pesquisável de sensores) cabem em uma única tela.
- **LibreHardwareMonitor `v0.9.6` embutido** (`NetPulseHardwareProbe.exe` + `LibreHardwareMonitorLib.dll`) com **fallback automático de temperatura da CPU** via `Win32_PerfFormattedData_Counters_ThermalZoneInformation` e `MSAcpi_ThermalZoneTemperature` (funciona mesmo sem privilégios de administrador ou com Windows 11 Core Isolation / HVCI ativo).
- **Configuração Local ou Cloud no canto superior direito:** ícone de engrenagem abre a conexão com Servidor Local (LAN) ou NetPulse Cloud (HTTPS).
- **Inicialização minimizada na bandeja do Windows (`--minimized`)** via Tarefa Agendada elevada (`/RL HIGHEST`) e **abertura automática das portas necessárias no Firewall do Windows** (`TCP 443`, `TCP 3000`, `TCP 3010`, `TCP 8085` loopback, `UDP 161` e `ICMPv4`).
- **Versão verdadeiramente portátil:** ao rodar fora de `Arquivos de Programas`, grava banco e logs na própria pasta local (`<pasta-do-portátil>\data`), sem conflitos de permissão com `ProgramData`.

---

## Segurança

| Recurso | Implementação |
|---|---|
| Criptografia de segredos | **AES-256-GCM** para comunidades SNMP, tokens de agente e senha SMTP (`src/server/cryptoSecrets.ts`) |
| Códigos de ativação e tokens | Armazenados apenas como **hash SHA-256** (`NP-XXXX-XXXX-XXXX` e `npa_*`) |
| Proteção de senhas | Hash **scrypt** com salt individual + tokens de sessão assinados via **HMAC** |
| Comunidades SNMP | Nunca retornadas em texto puro pela API e nunca enviadas ao NetPulse Cloud |
| Proteção contra abuso | **Rate limiting** nas rotas de login, recuperação, ativação e sincronização + mascaramento de segredos nos logs |
| Isolamento Multi-Tenant | Aplicado no backend (`resolveTenantScope`) em todas as consultas e ações do NetPulse Cloud |

---

## Instalação e Execução (Desenvolvimento)

### Pré-requisitos
- **Node.js 22+** (testado em Node v24)
- **Windows** com `.NET Framework 4.7.2+` (`csc.exe`) para compilação dos instaladores `.exe` e do `NetPulseHardwareProbe.exe`

### Rodar localmente
```bash
git clone https://github.com/Leydson22/Monitoramento.git
cd Monitoramento
npm ci --legacy-peer-deps
cp .env.example .env
npm run dev
```
Acesse em: `http://localhost:3000`

### Comandos Disponíveis

| Comando | Descrição |
|---|---|
| `npm run dev` | Inicia backend + frontend (Vite HMR) em modo desenvolvimento (`http://localhost:3000`) |
| `npm run lint` | Verifica tipagem TypeScript (`tsc --noEmit`) |
| `npm test` | Executa a suíte completa de testes automatizados (45 testes) |
| `npm run build` | Compila o frontend de produção em `dist/` |
| `npm run build:server` | Empacota backend + runtime Node.js + `better-sqlite3` em `dist-server/` |
| `npm run lhm:fetch` | Baixa/verifica a biblioteca oficial `LibreHardwareMonitorLib` (`v0.9.6`) |
| `npm run desktop:build` | Gera instalador `.exe`, pacote portátil `.zip` e pasta portátil do **Servidor (`NetPulse Local`)** |
| `npm run agent:build` | Gera instalador `.exe`, pacote portátil `.zip` e pasta portátil do **Cliente (`System Monitor`)** |

---

## Geração de Releases para Distribuição (Windows)

```bash
# Servidor (NetPulse Local / Cloud / Híbrido)
npm run desktop:build

# Cliente (System Monitor + LibreHardwareMonitor)
npm run agent:build
```

Os artefatos são gerados em `release/`:

- **Servidor:**
  - `release/NetPulse-Local-Setup-2.0.1.exe` — Instalador único Windows
  - `release/NetPulse-Local-Portable-2.0.1.zip` — Versão portátil compactada
  - `release/NetPulse-Local-Portable/` — Pasta portátil pronta para execução
- **Cliente (`System Monitor`):**
  - `release/NetPulse-Agent-Setup-2.0.1.exe` — Instalador único (com Firewall + Tarefa Agendada elevada + início minimizado na bandeja)
  - `release/NetPulse-Client-Agent-Portable-2.0.1.zip` — Versão portátil compactada
  - `release/NetPulse-Client-Agent-Portable/` — Pasta portátil pronta para execução

---

## Estrutura do Projeto

```text
├── server.ts                          # Servidor Express, rotas de auth/local/cloud/hardware e Vite/SPA
├── src/
│   ├── App.tsx                        # Roteamento principal (Modo Servidor e Modo Cliente sem login)
│   ├── components/
│   │   ├── AppShell.tsx               # Shell lateral (Servidor) e cabeçalho limpo Full HD (Cliente)
│   │   ├── MonitoringView.tsx         # Monitoramento em tempo real (ICMP, SNMP, Disk U/T, alertas)
│   │   ├── HostHardwareView.tsx       # Dashboard LibreHardwareMonitor + System Monitor Full HD
│   │   ├── NetPulseCloudView.tsx      # Painel multi-tenant (Clientes, Instalações, Ativos, Incidentes)
│   │   ├── CloudSyncPanel.tsx         # Conexão e fila de sincronização (Local LAN / Cloud HTTPS)
│   │   ├── DiscoveryInventoryView.tsx # Varredura ARP, inventário e exportação CSV/XLSX/PDF
│   │   ├── AssetGroupsView.tsx        # Grupos de ativos com ícones e cores
│   │   ├── AssetsView.tsx             # Cadastro/edição de ativos e teste SNMP
│   │   ├── LogsView.tsx               # Incidentes, e-mails e auditoria
│   │   └── SystemSettingsView.tsx     # Configurações SMTP e sincronização
│   ├── server/
│   │   ├── db.ts                      # SQLite WAL + migrações versionadas não-destrutivas
│   │   ├── monitorEngine.ts           # Motor assíncrono de ICMP, SNMP, discos e incidentes
│   │   ├── hardwareMonitor.ts         # Coletor LibreHardwareMonitor + fallback térmico Windows/Linux
│   │   ├── snmpClient.ts              # Cliente SNMP v1/v2c nativo (ASN.1 BER)
│   │   ├── arpDiscovery.ts            # Varredura ARP / OUI / fingerprint
│   │   ├── cryptoSecrets.ts           # AES-256-GCM, SHA-256 e mascaramento de segredos
│   │   ├── agent/                     # Fila offline sync_outbox e worker de envio HTTPS
│   │   └── cloud/                     # API multi-tenant, ativação, ingestão e isolamento
│   └── services/api.ts                # Cliente HTTP tipado
├── installer/                         # Fontes C# (.NET) dos instaladores, launchers e Hardware Probe
├── scripts/                           # Scripts de build de ícone, backend, LHM e instaladores Windows
├── docs/
│   ├── NETPULSE_2.0_GUIA_OPERACIONAL.md
│   └── sql/cloud-postgres-schema.sql  # DDL PostgreSQL para escala multi-cliente em VPS
└── CHANGELOG.md                       # Histórico completo de versões (SemVer)
```

---

## Documentação Adicional

- [Guia Operacional Completo (Instalação, VPS, Atualização e Recuperação)](docs/NETPULSE_2.0_GUIA_OPERACIONAL.md)
- [Schema PostgreSQL de Referência para NetPulse Cloud](docs/sql/cloud-postgres-schema.sql)
- [Histórico de Alterações (CHANGELOG.md)](CHANGELOG.md)

---

## Autor

Desenvolvido por **Sandro B. Siqueira** — © 2026
