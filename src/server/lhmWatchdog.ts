import { execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { fetchLhmRawJsonAuto } from './hardwareMonitor';

const execFileAsync = promisify(execFile);

const TASK_NAME = 'NetPulse_LibreHardwareMonitor';
const RESTART_COOLDOWN_MS = 60_000;
const WATCHDOG_INTERVAL_MS = 30_000;

let watchdogTimer: NodeJS.Timeout | null = null;
let lastLaunchAttemptMs = 0;
let checkInFlight = false;

export function findBundledLhmExecutable(): string | null {
  const candidates = [
    process.env.LHM_EXE_PATH?.trim(),
    path.resolve(process.cwd(), 'tools', 'LibreHardwareMonitor', 'LibreHardwareMonitor.exe'),
    // Quando rodando dentro do pacote portátil/instalado: <installDir>\server\runtime\node.exe
    path.resolve(path.dirname(process.execPath), '..', '..', 'tools', 'LibreHardwareMonitor', 'LibreHardwareMonitor.exe'),
  ].filter((p): p is string => Boolean(p));

  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Verifica se o LibreHardwareMonitor está respondendo na porta 8085.
 * Se não estiver, tenta iniciá-lo silenciosamente via Tarefa Agendada elevada
 * (`NetPulse_LibreHardwareMonitor`) e, como fallback, via executável embutido
 * em `tools/LibreHardwareMonitor/LibreHardwareMonitor.exe` (janela oculta).
 * Nunca lança exceção: em caso de bloqueio, a coleta segue normalmente via WMI/psutil.
 */
export async function ensureLhmRunningSilent(forceCheck = false): Promise<boolean> {
  if (process.platform !== 'win32') return false;

  // 1. Já está respondendo?
  const alive = await fetchLhmRawJsonAuto(1000);
  if (alive) return true;

  const now = Date.now();
  if (!forceCheck && now - lastLaunchAttemptMs < RESTART_COOLDOWN_MS) {
    return false;
  }
  lastLaunchAttemptMs = now;

  // 2. Tenta disparar a Tarefa Agendada elevada (sem UAC)
  try {
    await execFileAsync('schtasks.exe', ['/Run', '/TN', TASK_NAME], {
      timeout: 3000,
      windowsHide: true,
    });
    await sleep(1800);
    const afterTask = await fetchLhmRawJsonAuto(1200);
    if (afterTask) return true;
  } catch {
    // Tarefa agendada não existe ou não pôde ser iniciada — tenta executável embutido
  }

  // 3. Fallback: iniciar LibreHardwareMonitor.exe embutido em modo oculto
  const bundledExe = findBundledLhmExecutable();
  if (bundledExe) {
    try {
      const child = spawn(bundledExe, [], {
        cwd: path.dirname(bundledExe),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      await sleep(2000);
      const afterSpawn = await fetchLhmRawJsonAuto(1200);
      return Boolean(afterSpawn);
    } catch {
      // Ambiente sem privilégios ou bloqueado — segue fallback WMI/psutil silenciosamente
    }
  }

  return false;
}

export function startLhmWatchdog(): void {
  if (process.platform !== 'win32' || watchdogTimer) return;

  // Verificação imediata no boot do agente
  void ensureLhmRunningSilent(true).catch(() => {});

  watchdogTimer = setInterval(() => {
    if (checkInFlight) return;
    checkInFlight = true;
    void ensureLhmRunningSilent(false)
      .catch(() => {})
      .finally(() => {
        checkInFlight = false;
      });
  }, WATCHDOG_INTERVAL_MS);
  watchdogTimer.unref?.();
}

export function stopLhmWatchdog(): void {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}
