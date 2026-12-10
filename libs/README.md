# Integração com LibreHardwareMonitor (Sensores Reais de Hardware no Windows)

O [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) é uma aplicação/biblioteca **.NET (C#)** e **não deve ser instalado via `pip`**.

O NetPulse Local detecta automaticamente os sensores reais de temperatura de **CPU** (`CPU Package`, `Core Tctl/Tdie` ou média dos núcleos) e **Discos SMART/NVMe** em cascata:

## Opção 1 — Recomendada: Web Server HTTP (Porta `8085`)
1. Baixe a versão oficial em: https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases
2. Execute `LibreHardwareMonitor.exe` como **Administrador** no servidor Windows.
3. No menu **Options → Remote Web Server**, ative **Run** (porta padrão `8085`).
4. O NetPulse Local (tanto no **Host Local** quanto no agente **`netpulse_local.py --agent`**) consultará automaticamente `http://127.0.0.1:8085/data.json`.
   - Para usar outra porta ou URL, defina a variável de ambiente `LHM_PORT` ou `LHM_URL`.

## Opção 2 — WMI (`root\LibreHardwareMonitor`)
- Basta manter o `LibreHardwareMonitor.exe` aberto em execução como Administrador; o NetPulse consulta automaticamente o namespace WMI `root\LibreHardwareMonitor` se a porta HTTP não estiver ativa.

## Opção 3 — DLL Direta (`LibreHardwareMonitorLib.dll` com `pythonnet`)
1. Copie o arquivo oficial `LibreHardwareMonitorLib.dll` (do pacote de release do LibreHardwareMonitor) para esta pasta:
   `libs/LibreHardwareMonitorLib.dll`
2. No agente Python (`hardware_monitor.py` / `netpulse_local.py`), instale `pip install pythonnet` e execute com privilégios administrativos.
3. Caso o LibreHardwareMonitor não esteja ativo, o sistema faz fallback automático e seguro para sensores nativos/`psutil` sem interromper o monitoramento.
