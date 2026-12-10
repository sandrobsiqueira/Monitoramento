import os from 'os';
import type { NetworkAsset } from '../types/models';

export function detectLanServerUrl(port = 3000): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && !/localhost|127\.0\.0\.1|MY_APP_URL/i.test(envUrl)) {
    return envUrl.replace(/\/$/, '');
  }
  const interfaces = os.networkInterfaces();
  const candidates: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        candidates.push(info.address);
      }
    }
  }
  // Prioriza IPs típicos de LAN (192.168.x.x / 10.x.x.x) que não sejam adaptadores virtuais .56.1
  const preferred =
    candidates.find((ip) => /^192\.168\./.test(ip) && !ip.endsWith('.56.1')) ??
    candidates.find((ip) => /^10\./.test(ip)) ??
    candidates[0];
  return preferred ? `http://${preferred}:${port}` : `http://127.0.0.1:${port}`;
}

export function buildPythonLocalScript(
  assets: NetworkAsset[],
  defaultServerUrl = detectLanServerUrl(3000),
): string {
  const serializedAssets = JSON.stringify(
    assets.map((a) => ({
      name: a.name,
      asset_type: a.asset_type,
      ip_address: a.ip_address,
      location: a.location,
      alert_mode: a.alert_mode,
      alert_email: a.alert_email,
      check_interval_sec: a.check_interval_sec,
    })),
    null,
    4,
  );

  return `#!/usr/bin/env python3
"""
NetPulse Local — Agente de Telemetria em Python 3 (Windows / Linux / macOS)
Execução direta (envia CPU, Memória, Temperatura e Rede para o servidor NetPulse):
    python netpulse_local.py

Opcional (informando outro endereço de servidor):
    python netpulse_local.py --agent http://192.168.1.2:3000

No Windows funciona direto sem precisar instalar pacotes extras (usa CIM/PowerShell nativo).
Opcionalmente, instalar psutil acelera a coleta: pip install psutil
"""

import json
import os
import platform
import re
import smtplib
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from email.message import EmailMessage

try:
    import psutil
except ImportError:
    psutil = None

PSEUDO_FSTYPES = {
    "tmpfs", "devtmpfs", "squashfs", "overlay", "proc", "sysfs", "devpts",
    "cgroup", "cgroup2", "autofs", "mqueue", "hugetlbfs", "debugfs", "tracefs",
    "fusectl", "pstore", "ramfs", "iso9660", "udf", "cdrom",
}

SERVER_URL = os.environ.get("NETPULSE_SERVER_URL", "${defaultServerUrl}")
ASSET_IP_OVERRIDE = os.environ.get("NETPULSE_ASSET_IP", "")
DB_FILE = os.environ.get("NETPULSE_DB", "netpulse_local.db")
SMTP_HOST = os.environ.get("SMTP_HOST", "")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USER = os.environ.get("SMTP_USER", "")
SMTP_PASS = os.environ.get("SMTP_PASS", "")
SMTP_FROM = os.environ.get("SMTP_FROM", "netpulse@local.lan")

REGISTERED_ASSETS = json.loads(r'''${serializedAssets}''')


def init_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_FILE, check_same_thread=False)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS incident_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            asset_name TEXT NOT NULL,
            asset_type TEXT NOT NULL,
            ip_address TEXT NOT NULL,
            lost_at TEXT NOT NULL,
            recovered_at TEXT,
            alert_mode TEXT NOT NULL,
            details TEXT NOT NULL
        )
    """)
    conn.commit()
    return conn


def detect_local_ip(target_url: str) -> str:
    try:
        host = target_url.split("://", 1)[-1].split("/", 1)[0].split(":", 1)[0]
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect((host, 3000))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except Exception:
        return ""


def ping_host(ip_address: str) -> tuple[bool, float | None]:
    param = "-n" if platform.system().lower() == "windows" else "-c"
    cmd = ["ping", param, "1", ip_address]
    started = time.perf_counter()
    try:
        res = subprocess.run(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=3,
            check=False,
        )
        elapsed_ms = round((time.perf_counter() - started) * 1000.0, 1)
        return (res.returncode == 0, elapsed_ms if res.returncode == 0 else None)
    except Exception:
        return (False, None)


def send_alert_email(recipient: str, subject: str, body: str) -> None:
    if not (SMTP_HOST and SMTP_USER and SMTP_PASS and recipient):
        print(f"[ALERTA LOCAL] Para: {recipient} | Assunto: {subject}")
        return
    msg = EmailMessage()
    msg["From"] = SMTP_FROM
    msg["To"] = recipient
    msg["Subject"] = subject
    msg.set_content(body)
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=10) as server:
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.send_message(msg)


def collect_windows_native_telemetry() -> dict:
    ps_script = r"""
$cpu = $null
try {
  $procs = Get-CimInstance -ClassName Win32_Processor -ErrorAction SilentlyContinue
  $loads = @($procs | Where-Object { $null -ne $_.LoadPercentage } | ForEach-Object { [double]$_.LoadPercentage })
  if ($loads.Count -gt 0) { $cpu = [math]::Round(($loads | Measure-Object -Average).Average, 1) }
} catch {}
$mem = $null
try {
  $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction SilentlyContinue
  if ($os -and $os.TotalVisibleMemorySize -gt 0) {
    $used = [double]$os.TotalVisibleMemorySize - [double]$os.FreePhysicalMemory
    $mem = [math]::Round(($used / [double]$os.TotalVisibleMemorySize) * 100.0, 1)
  }
} catch {}
$temp = $null
try {
  $zones = Get-CimInstance -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue
  $vals = @()
  foreach ($z in $zones) {
    if ($z.HighPrecisionTemperature -and $z.HighPrecisionTemperature -gt 2731) {
      $c = ($z.HighPrecisionTemperature / 10.0) - 273.15
      if ($c -ge 5 -and $c -le 115) { $vals += $c }
    } elseif ($z.Temperature -and $z.Temperature -gt 273) {
      $c = $z.Temperature - 273.15
      if ($c -ge 5 -and $c -le 115) { $vals += $c }
    }
  }
  if ($vals.Count -gt 0) { $temp = [math]::Round(($vals | Measure-Object -Maximum).Maximum, 1) }
} catch {}
$rx = 0
$tx = 0
try {
  $nics = Get-CimInstance -ClassName Win32_PerfFormattedData_Tcpip_NetworkInterface -ErrorAction SilentlyContinue
  foreach ($n in $nics) {
    if ($n.BytesReceivedPersec) { $rx += [double]$n.BytesReceivedPersec }
    if ($n.BytesSentPersec) { $tx += [double]$n.BytesSentPersec }
  }
} catch {}
@{
  cpu_usage = $cpu
  memory_usage = $mem
  temperature_c = $temp
  network_rx_mbps = [math]::Round(($rx * 8.0) / 1000000.0, 2)
  network_tx_mbps = [math]::Round(($tx * 8.0) / 1000000.0, 2)
} | ConvertTo-Json -Compress
""".strip()

    try:
        res = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps_script],
            capture_output=True,
            text=True,
            timeout=6,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            return json.loads(res.stdout.strip())
    except Exception:
        pass
    return {
        "cpu_usage": None,
        "memory_usage": None,
        "temperature_c": None,
        "network_rx_mbps": None,
        "network_tx_mbps": None,
    }


def _parse_celsius(raw):
    if isinstance(raw, (int, float)):
        val = float(raw)
        return round(val, 1) if 5.0 <= val <= 125.0 else None
    if isinstance(raw, str):
        m = re.search(r"(-?\\d+(?:[.,]\\d+)?)", raw.strip())
        if not m:
            return None
        try:
            val = float(m.group(1).replace(",", "."))
            return round(val, 1) if 5.0 <= val <= 125.0 else None
        except ValueError:
            return None
    return None


def _parse_lhm_json_tree(tree) -> dict:
    if not isinstance(tree, dict):
        return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}
    cpu_pkg, cpu_tctl, cpu_cores, disk_temps = [], [], [], []

    def walk(node, in_cpu, in_storage, in_temp):
        text = str(node.get("Text", "")).strip()
        lower = text.lower()
        img = str(node.get("ImageURL", "")).lower()
        sid = str(node.get("SensorId", "")).lower()
        ntype = str(node.get("Type", "")).lower()
        is_cpu = in_cpu or "cpu.png" in img or "/cpu/" in sid or bool(re.search(r"\\b(intel\\s+core|amd\\s+ryzen|amd\\s+epyc|intel\\s+xeon|processor)\\b", lower))
        is_storage = in_storage or any(k in img for k in ("hdd.png", "ssd.png", "nvme.png")) or any(k in sid for k in ("/nvme/", "/hdd/", "/sata/", "/ata/", "/scsi/"))
        is_temp = in_temp or lower in ("temperatures", "temperaturas") or ntype == "temperature" or "/temperature/" in sid
        children = node.get("Children") or []
        val_raw = node.get("Value")
        if not children and val_raw is not None and (is_temp or "°C" in str(val_raw)):
            t = _parse_celsius(val_raw)
            if t is not None:
                if is_cpu and not is_storage:
                    if "package" in lower:
                        cpu_pkg.append(t)
                    elif any(k in lower for k in ("tctl", "tdie", "ccd1")):
                        cpu_tctl.append(t)
                    elif "core" in lower:
                        cpu_cores.append(t)
                elif is_storage:
                    disk_temps.append(t)
        for ch in children:
            if isinstance(ch, dict):
                walk(ch, is_cpu and not is_storage, is_storage, is_temp)

    walk(tree, False, False, False)
    cpu_t = cpu_pkg[0] if cpu_pkg else cpu_tctl[0] if cpu_tctl else (round(sum(cpu_cores) / len(cpu_cores), 1) if cpu_cores else None)
    has_any = cpu_t is not None or len(disk_temps) > 0
    return {"cpu_temp_c": cpu_t, "disk_temps_c": disk_temps, "source": "LibreHardwareMonitor" if has_any else None}


def collect_lhm_sensors() -> dict:
    # Camada 1 — HTTP JSON LibreHardwareMonitor (http://127.0.0.1:8085/data.json, timeout 1.5s)
    lhm_url = os.environ.get("LHM_URL", "").strip() or f"http://127.0.0.1:{os.environ.get('LHM_PORT', '8085').strip() or '8085'}/data.json"
    try:
        req = urllib.request.Request(lhm_url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            if resp.status == 200:
                parsed = _parse_lhm_json_tree(json.loads(resp.read().decode("utf-8", errors="ignore")))
                if parsed.get("source") == "LibreHardwareMonitor":
                    return parsed
    except Exception:
        pass

    # Camada 2 — WMI root\\LibreHardwareMonitor (Windows)
    if platform.system().lower() == "windows":
        ps_lhm = r"""
$out = @{ cpu_temp_c = $null; disk_temps_c = @() }
try {
  $sensors = Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Sensor -ErrorAction SilentlyContinue | Where-Object { $_.SensorType -eq 'Temperature' }
  $pkg = $null; $tctl = $null; $cores = @(); $disks = @()
  foreach ($s in $sensors) {
    $v = [double]$s.Value
    if ($v -lt 5 -or $v -gt 125) { continue }
    $nm = [string]$s.Name; $id = [string]$s.Identifier
    if ($id -match '/(nvme|hdd|sata|ata|scsi)/') { $disks += [math]::Round($v, 1) }
    elseif ($id -match 'cpu') {
      if ($nm -match 'Package') { $pkg = [math]::Round($v, 1) }
      elseif ($nm -match 'Tctl|Tdie|CCD1') { if ($null -eq $tctl) { $tctl = [math]::Round($v, 1) } }
      elseif ($nm -match 'Core') { $cores += $v }
    }
  }
  if ($null -ne $pkg) { $out.cpu_temp_c = $pkg }
  elseif ($null -ne $tctl) { $out.cpu_temp_c = $tctl }
  elseif ($cores.Count -gt 0) { $out.cpu_temp_c = [math]::Round(($cores | Measure-Object -Average).Average, 1) }
  $out.disk_temps_c = $disks
} catch {}
$out | ConvertTo-Json -Compress
""".strip()
        try:
            res = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps_lhm], capture_output=True, text=True, timeout=3.5, check=False)
            if res.returncode == 0 and res.stdout.strip():
                d = json.loads(res.stdout.strip())
                ct = _parse_celsius(d.get("cpu_temp_c"))
                raw_dt = d.get("disk_temps_c") or []
                if isinstance(raw_dt, (int, float)):
                    raw_dt = [raw_dt]
                dts = [t for t in (_parse_celsius(x) for x in raw_dt) if t is not None]
                if ct is not None or dts:
                    return {"cpu_temp_c": ct, "disk_temps_c": dts, "source": "LibreHardwareMonitor"}
        except Exception:
            pass

        # Camada 3 — libs/LibreHardwareMonitorLib.dll via pythonnet (opcional/automático)
        dll_candidates = [
            os.environ.get("LHM_DLL_PATH", "").strip(),
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "libs", "LibreHardwareMonitorLib.dll"),
            os.path.join(os.getcwd(), "libs", "LibreHardwareMonitorLib.dll"),
        ]
        dll_path = next((p for p in dll_candidates if p and os.path.isfile(p)), None)
        if dll_path:
            try:
                import clr  # type: ignore
                clr.AddReference(dll_path)
                from LibreHardwareMonitor import Hardware  # type: ignore
                comp = Hardware.Computer()
                comp.IsCpuEnabled = True
                comp.IsStorageEnabled = True
                comp.Open()
                pkg, tctl, cores, dts = None, None, [], []
                try:
                    for hw in comp.Hardware:
                        hw.Update()
                        ht = str(hw.HardwareType).lower()
                        for s in hw.Sensors:
                            if str(s.SensorType).lower() != "temperature":
                                continue
                            val = _parse_celsius(s.Value)
                            if val is None:
                                continue
                            sn = str(s.Name).lower()
                            if "cpu" in ht:
                                if "package" in sn:
                                    pkg = val
                                elif "tctl" in sn or "tdie" in sn:
                                    tctl = tctl or val
                                elif "core" in sn:
                                    cores.append(val)
                            elif "storage" in ht:
                                dts.append(val)
                finally:
                    comp.Close()
                ct = pkg if pkg is not None else tctl if tctl is not None else (round(sum(cores) / len(cores), 1) if cores else None)
                if ct is not None or dts:
                    return {"cpu_temp_c": ct, "disk_temps_c": dts, "source": "LibreHardwareMonitor"}
            except Exception:
                pass

    return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}


def collect_disk_telemetry(disk_temps_c: list) -> dict:
    partitions = []
    if psutil is not None:
        seen = set()
        for part in psutil.disk_partitions(all=False):
            fstype = (part.fstype or "").strip()
            opts = (part.opts or "").lower()
            if not fstype or fstype.lower() in PSEUDO_FSTYPES or "cdrom" in opts:
                continue
            mount = part.mountpoint.rstrip("\\\\") if platform.system().lower() == "windows" else part.mountpoint
            if not mount:
                mount = part.mountpoint
            if mount in seen:
                continue
            try:
                usage = psutil.disk_usage(part.mountpoint)
            except Exception:
                continue
            if usage.total <= 0:
                continue
            seen.add(mount)
            temp_val = disk_temps_c[len(partitions)] if len(partitions) < len(disk_temps_c) else None
            partitions.append({
                "mount": mount,
                "fstype": fstype,
                "used_bytes": int(usage.used),
                "free_bytes": int(usage.free),
                "total_bytes": int(usage.total),
                "percent": round((usage.used / usage.total) * 100.0, 1),
                "temp_c": temp_val,
            })
    elif platform.system().lower() == "windows":
        ps_disk = r"""
$disks = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction SilentlyContinue | ForEach-Object {
  if ($_.Size -and [double]$_.Size -gt 0) {
    $tot = [int64]$_.Size; $free = [int64]$_.FreeSpace; $used = [math]::Max(0, $tot - $free)
    @{ mount = [string]$_.DeviceID; fstype = if ($_.FileSystem) { [string]$_.FileSystem } else { 'NTFS' }; used_bytes = $used; free_bytes = $free; total_bytes = $tot; percent = [math]::Round(($used / [double]$tot) * 100.0, 1) }
  }
})
$disks | ConvertTo-Json -Compress
""".strip()
        try:
            res = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps_disk], capture_output=True, text=True, timeout=4, check=False)
            if res.returncode == 0 and res.stdout.strip():
                raw = json.loads(res.stdout.strip())
                items = raw if isinstance(raw, list) else [raw]
                for idx, item in enumerate(items):
                    if isinstance(item, dict) and item.get("total_bytes", 0) > 0:
                        item["temp_c"] = disk_temps_c[idx] if idx < len(disk_temps_c) else None
                        partitions.append(item)
        except Exception:
            pass

    if not partitions:
        return {
            "disk_used_bytes": None,
            "disk_free_bytes": None,
            "disk_total_bytes": None,
            "disk_percent": None,
            "disk_partitions": [],
        }

    total_b = sum(p["total_bytes"] for p in partitions)
    used_b = sum(p["used_bytes"] for p in partitions)
    free_b = sum(p["free_bytes"] for p in partitions)
    return {
        "disk_used_bytes": int(used_b),
        "disk_free_bytes": int(free_b),
        "disk_total_bytes": int(total_b),
        "disk_percent": round((used_b / total_b) * 100.0, 1) if total_b > 0 else None,
        "disk_partitions": partitions,
    }


def collect_local_telemetry() -> dict:
    is_windows = platform.system().lower() == "windows"
    lhm = collect_lhm_sensors()
    disk = collect_disk_telemetry(lhm.get("disk_temps_c") or [])
    result = {
        "cpu_usage": None,
        "memory_usage": None,
        "temperature_c": lhm.get("cpu_temp_c"),
        "network_rx_mbps": None,
        "network_tx_mbps": None,
        "disk_used_bytes": disk["disk_used_bytes"],
        "disk_free_bytes": disk["disk_free_bytes"],
        "disk_total_bytes": disk["disk_total_bytes"],
        "disk_percent": disk["disk_percent"],
        "disk_partitions": disk["disk_partitions"],
        "telemetry_source_hw": lhm.get("source") or ("psutil" if psutil is not None else None),
    }

    if psutil is not None:
        net1 = psutil.net_io_counters()
        t1 = time.perf_counter()
        cpu = psutil.cpu_percent(interval=1.0)
        net2 = psutil.net_io_counters()
        elapsed = max(0.1, time.perf_counter() - t1)
        result["cpu_usage"] = round(cpu, 1)
        result["memory_usage"] = round(psutil.virtual_memory().percent, 1)
        result["network_rx_mbps"] = max(
            0.0, round(((net2.bytes_recv - net1.bytes_recv) * 8.0) / (elapsed * 1_000_000.0), 2)
        )
        result["network_tx_mbps"] = max(
            0.0, round(((net2.bytes_sent - net1.bytes_sent) * 8.0) / (elapsed * 1_000_000.0), 2)
        )
        if result["temperature_c"] is None and hasattr(psutil, "sensors_temperatures"):
            temps = psutil.sensors_temperatures() or {}
            for entries in temps.values():
                if entries:
                    result["temperature_c"] = round(entries[0].current, 1)
                    break

    if is_windows and (
        result["cpu_usage"] is None
        or result["memory_usage"] is None
        or result["temperature_c"] is None
        or result["network_rx_mbps"] is None
    ):
        native = collect_windows_native_telemetry()
        for key in ("cpu_usage", "memory_usage", "temperature_c", "network_rx_mbps", "network_tx_mbps"):
            if result[key] is None and native.get(key) is not None:
                result[key] = native[key]

    return result


def push_agent_loop(server_url: str, asset_ip: str = "") -> None:
    endpoint = server_url.rstrip("/") + "/api/telemetry/ingest"
    local_ip = asset_ip.strip() or detect_local_ip(server_url)
    print(f"======================================================")
    print(f"NetPulse Agente de Telemetria iniciado!")
    print(f"Servidor destino : {endpoint}")
    print(f"IP desta máquina : {local_ip or '(detectado pelo servidor)'}")
    print(f"======================================================")

    while True:
        payload = collect_local_telemetry()
        if local_ip:
            payload["ip_address"] = local_ip
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            endpoint,
            data=data,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                print(
                    f"[OK {resp.status}] CPU={payload['cpu_usage']}% | "
                    f"RAM={payload['memory_usage']}% | "
                    f"Disk={payload.get('disk_percent')}% | "
                    f"Temp={payload['temperature_c']}°C ({payload.get('telemetry_source_hw') or 'nativo'}) | "
                    f"Rede={payload['network_rx_mbps']} Mbps"
                )
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="ignore")
            print(f"[ERRO HTTP {exc.code}] {err_body}")
        except Exception as exc:
            print(f"[ERRO CONEXÃO] Não foi possível enviar para {endpoint}: {exc}")
        time.sleep(3)


def monitor_loop() -> None:
    conn = init_db()
    offline_state: dict[str, str] = {}
    print(f"NetPulse Local Python (modo monitor) iniciado com {len(REGISTERED_ASSETS)} ativo(s)...")

    while True:
        now_iso = datetime.now(timezone.utc).isoformat()
        for asset in REGISTERED_ASSETS:
            ip = asset["ip_address"]
            name = asset["name"]
            asset_type = asset["asset_type"]
            alert_mode = asset["alert_mode"]
            ok, latency = ping_host(ip)

            if not ok and ip not in offline_state:
                offline_state[ip] = now_iso
                details = f"Perda de ping detectada para {name} ({ip}) em {asset['location']}."
                conn.execute(
                    "INSERT INTO incident_logs (asset_name, asset_type, ip_address, lost_at, alert_mode, details) VALUES (?, ?, ?, ?, ?, ?)",
                    (name, asset_type, ip, now_iso, alert_mode, details),
                )
                conn.commit()
                if alert_mode in ("tela", "ambos"):
                    print(f"[ALERTA TELA] {now_iso} - {details}")
                if alert_mode in ("email", "ambos"):
                    send_alert_email(
                        asset.get("alert_email", ""),
                        f"[NetPulse] Perda de Ping: {name}",
                        details,
                    )
            elif ok and ip in offline_state:
                offline_state.pop(ip, None)
                conn.execute(
                    "UPDATE incident_logs SET recovered_at = ? WHERE ip_address = ? AND recovered_at IS NULL",
                    (now_iso, ip),
                )
                conn.commit()
                print(f"[RECUPERADO] {name} ({ip}) voltou a responder em {latency} ms")
            elif ok and asset_type in ("servidor", "switch"):
                telem = collect_local_telemetry()
                print(f"[OK] {name} ({ip}) | Ping: {latency} ms | Telemetria: {telem}")

        time.sleep(5)


if __name__ == "__main__":
    if "--monitor" in sys.argv:
        t = threading.Thread(target=monitor_loop, daemon=False)
        t.start()
    else:
        url = SERVER_URL
        if "--agent" in sys.argv:
            idx = sys.argv.index("--agent")
            if idx + 1 < len(sys.argv):
                url = sys.argv[idx + 1]
        push_agent_loop(url, ASSET_IP_OVERRIDE)
`;
}
