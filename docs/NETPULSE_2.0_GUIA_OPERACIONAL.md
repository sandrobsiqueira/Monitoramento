# NetPulse 2.0 — Guia Operacional (Instalação, Configuração, Atualização e Recuperação)

## 1. Modos de Operação

O NetPulse 2.0 mantém **100% da operação local (Modo A)** e adiciona **sincronização remota segura compatível com CGNAT (Modo B)** e **servidor central multi-tenant (NetPulse Cloud)**.

| Modo (`NETPULSE_MODE`) | Uso Recomendado | Monitoramento Local (ICMP/SNMP/ARP) | API/UI NetPulse Cloud |
|---|---|---|---|
| `local` | Instalações em clientes / filiais (100% offline ou conectado ao Cloud via Agente) | Ativo | Desativado |
| `cloud` | VPS / servidor público central recebendo múltiplos clientes | Desativado (nunca sonda IPs privados) | Ativo |
| `hybrid` *(padrão)* | Matriz, homologação e ambiente unificado | Ativo | Ativo |

---

## 2. Implantação do Servidor Central (NetPulse Cloud em VPS)

1. Configure um servidor Linux/Windows com Node.js 22+ e proxy reverso TLS (Nginx, Caddy ou Cloudflare) escutando na **porta TCP 443 (HTTPS)** e encaminhando para `http://127.0.0.1:3000`.
2. Crie o arquivo `.env` a partir de `.env.example`:
   ```env
   NODE_ENV=production
   PORT=3000
   NETPULSE_MODE=cloud
   NETPULSE_TRUST_PROXY=true
   SESSION_SECRET=<chave-aleatoria-longa-64-chars>
   NETPULSE_ENCRYPTION_KEY=<chave-aleatoria-longa-64-chars>
   ```
3. Compile e inicie:
   ```bash
   npm ci --legacy-peer-deps
   npm run build
   npm run build:server
   node dist-server/server.cjs
   ```
4. **PostgreSQL (Escala Multi-Cliente):** Para implantações acima de 100 agentes concorrentes, utilize o DDL de referência em `docs/sql/cloud-postgres-schema.sql` (compatível com a camada `CloudRepository`).

---

## 3. Instalação no Cliente — App Dedicado (`NetPulse-Agent-Setup-2.0.0.exe`)

Para instalar **exclusivamente na máquina cliente** (sem exibir o painel administrativo multi-cliente do servidor central):

1. Gere o instalador dedicado do cliente na máquina de build:
   ```bash
   npm run agent:build
   ```
   Serão gerados:
   - **Instalador único do Cliente:** `release/NetPulse-Agent-Setup-2.0.0.exe`
   - **Versão portátil do Cliente:** `release/NetPulse-Client-Agent-Portable/NetPulseAgent.exe`
2. Execute `NetPulse-Agent-Setup-2.0.0.exe` no computador/servidor do cliente (solicita UAC para configurar Firewall e Tarefa Agendada elevada):
   - **LibreHardwareMonitor integrado (`v0.9.6`):** instala automaticamente `hardware/NetPulseHardwareProbe.exe` + `LibreHardwareMonitorLib.dll` (leitura completa de CPU, núcleos, GPU, VRAM, Discos/SMART, Placa-mãe, Ventoinhas RPM, Voltagens, Rede e Bateria).
   - **Modo exclusivo do cliente:** inicia fixo em `NETPULSE_MODE=local` (mostra Monitoramento Local, **Hardware da Máquina**, Ativos, Descoberta ARP & Inventário, Grupos, Logs e Sincronização Cloud).
   - **Inicialização automática com o Windows:** cria a Tarefa Agendada `NetPulseClientAgent` com privilégios elevados (`/RL HIGHEST`, argumento `--headless`) para iniciar silenciosamente em segundo plano sem prompt UAC e com leitura total de sensores.
   - **Abertura automática de portas no Firewall do Windows (`netsh advfirewall`):**
     - Saída **TCP 443** (*HTTPS Cloud Outbound*)
     - Saída **UDP 161** (*SNMP LAN Outbound*)
     - Saída **ICMPv4** (*Ping Outbound*)
     - Entrada **TCP 3000** na LAN (*Local Dashboard TCP 3000*, opcional)
     - *(A porta `8085` do LibreHardwareMonitor permanece restrita exclusivamente a `127.0.0.1`.)*
   - **Conexão ao NetPulse Cloud:** informe a **URL HTTPS** do servidor central e o **Código de Ativação** (`NP-XXXX-XXXX-XXXX`) para ativar automaticamente no primeiro boot (ou deixe em branco para usar somente em Modo Local e ativar depois).

> **Instalador completo (Servidor/Híbrido/Local):** continua disponível em `npm run desktop:build` → `release/NetPulse-Local-Setup-2.0.0.exe` (também incluindo o LibreHardwareMonitor).

---

## 4. Ativação Posterior (Pela Interface)

Caso o cliente tenha instalado em Modo A e deseje conectar ao NetPulse Cloud depois:
1. No servidor central (**NetPulse Cloud → Clientes**), cadastre o cliente e clique em **Gerar Código de Ativação**.
2. No NetPulse Local do cliente, acesse **Configurações do Sistema → Sincronização Cloud (Agente)**.
3. Informe a URL HTTPS do servidor central, o código temporário (`NP-XXXX-XXXX-XXXX`) e clique em **Ativar e Conectar**.
4. A credencial individual (`npa_*`) será salva criptografada (`AES-256-GCM`) e a sincronização iniciará automaticamente.

---

## 5. Atualização Sem Perda de Dados

- Todos os dados persistentes ficam isolados em `%LOCALAPPDATA%\NetPulse Local\data`:
  - `netpulse.db` (ativos, inventário, grupos, logs, auditoria, fila `sync_outbox` e configurações)
  - `.secrets.key` / `.smtp.key` (chaves de criptografia AES-256-GCM)
- Ao executar uma nova versão do `NetPulse-Local-Setup-2.x.x.exe`, apenas os binários em `%LOCALAPPDATA%\Programs\NetPulse Local` são substituídos; o diretório `data/` permanece intacto e migrações versionadas (`schema_migrations`) são aplicadas de forma não-destrutiva.

---

## 6. Recuperação, Queda de Internet e Revogação

- **Queda de internet:** o monitoramento local não sofre interrupção. Os eventos acumulam em `sync_outbox` com backoff exponencial (`5s` até `5min`) e são reenviados com deduplicação automática (`event_uid`) assim que a conexão retornar.
- **Revogação de instalação comprometida:** em **NetPulse Cloud → Instalações & Agentes**, clique em **Revogar**. O token é bloqueado instantaneamente (HTTP 401) e o agente entra em estado **Falha de autenticação**.
- **Backup e restauração:** faça backup da pasta `%LOCALAPPDATA%\NetPulse Local\data` (incluindo `netpulse.db` e `.secrets.key` / `.smtp.key`). Para restaurar em outra máquina, instale o NetPulse, encerre o aplicativo pela bandeja, copie a pasta `data/` e inicie novamente.
- **Desinstalação:** execute *Desinstalar NetPulse Local* no Menu Iniciar ou Painel de Controle e escolha **Não** quando perguntado se deseja excluir os dados locais, caso queira preservá-los.
