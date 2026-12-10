#!/usr/bin/env python3
"""
NetPulse Local — Coletor Modular de Hardware (LibreHardwareMonitor) e Disco (Disk U/T)

Este módulo implementa a detecção automática em cascata de sensores reais de hardware
(CPU e discos SMART/NVMe) usando o LibreHardwareMonitor (https://github.com/LibreHardwareMonitor/LibreHardwareMonitor),
SEM depender de instalação via pip (pois o LibreHardwareMonitor é uma aplicação/biblioteca .NET C#):

Camada 1 — HTTP JSON do LibreHardwareMonitor (padrão: http://127.0.0.1:8085/data.json, timeout 1.5s)
           Configure LHM_PORT ou LHM_URL no ambiente se utilizar outra porta.
Camada 2 — WMI root\\LibreHardwareMonitor (Windows, SensorType='Temperature')
Camada 3 — Biblioteca oficial libs/LibreHardwareMonitorLib.dll via pythonnet (opcional/automático)
           Coloque a DLL oficial em ./libs/LibreHardwareMonitorLib.dll e instale pythonnet caso queira leitura direta.
Camada 4 — Fallback seguro para psutil / sensores nativos sem gerar exceções em Linux ou sem privilégios elevados.
"""

from __future__ import annotations

import json
import os
import platform
import re
import subprocess
import urllib.request
from typing import Any

try:
    import psutil  # type: ignore
except ImportError:
    psutil = None

PSEUDO_FSTYPES = {
    "tmpfs",
    "devtmpfs",
    "squashfs",
    "overlay",
    "proc",
    "sysfs",
    "devpts",
    "cgroup",
    "cgroup2",
    "autofs",
    "mqueue",
    "hugetlbfs",
    "debugfs",
    "tracefs",
    "fusectl",
    "pstore",
    "ramfs",
    "iso9660",
    "udf",
    "cdrom",
}


def _parse_celsius(raw: Any) -> float | None:
    if isinstance(raw, (int, float)):
        val = float(raw)
        return round(val, 1) if 5.0 <= val <= 125.0 else None
    if isinstance(raw, str):
        text = raw.strip()
        m = re.search(r"(-?\d+(?:[.,]\d+)?)", text)
        if not m:
            return None
        try:
            val = float(m.group(1).replace(",", "."))
            if re.search(r"°\s*f\b|\bf\b", text, re.IGNORECASE):
                val = (val - 32.0) * 5.0 / 9.0
            return round(val, 1) if 5.0 <= val <= 125.0 else None
        except ValueError:
            return None
    return None


def parse_lhm_json_tree(tree: Any) -> dict[str, Any]:
    """Extrai temperatura real de CPU e discos da árvore JSON do LibreHardwareMonitor."""
    if not isinstance(tree, dict):
        return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}

    cpu_package: list[float] = []
    cpu_tctl: list[float] = []
    cpu_cores: list[float] = []
    disk_temps: list[float] = []

    def walk(node: dict[str, Any], in_cpu: bool, in_storage: bool, in_temp: bool) -> None:
        text = str(node.get("Text", "")).strip()
        lower = text.lower()
        img = str(node.get("ImageURL", "")).lower()
        sensor_id = str(node.get("SensorId", "")).lower()
        node_type = str(node.get("Type", "")).lower()

        is_cpu = (
            in_cpu
            or "cpu.png" in img
            or "/cpu/" in sensor_id
            or bool(re.search(r"\b(intel\s+core|amd\s+ryzen|amd\s+epyc|intel\s+xeon|processor)\b", lower))
        )
        is_storage = (
            in_storage
            or any(k in img for k in ("hdd.png", "ssd.png", "nvme.png"))
            or any(k in sensor_id for k in ("/nvme/", "/hdd/", "/sata/", "/ata/", "/scsi/"))
        )
        is_temp = (
            in_temp
            or lower in ("temperatures", "temperaturas")
            or node_type == "temperature"
            or "/temperature/" in sensor_id
        )

        children = node.get("Children") or []
        val_raw = node.get("Value")
        if not children and val_raw is not None and (is_temp or "°C" in str(val_raw)):
            temp = _parse_celsius(val_raw)
            if temp is not None:
                if is_cpu and not is_storage:
                    if "package" in lower:
                        cpu_package.append(temp)
                    elif any(k in lower for k in ("tctl", "tdie", "ccd1")):
                        cpu_tctl.append(temp)
                    elif "core" in lower:
                        cpu_cores.append(temp)
                elif is_storage:
                    disk_temps.append(temp)

        for child in children:
            if isinstance(child, dict):
                walk(child, is_cpu and not is_storage, is_storage, is_temp)

    walk(tree, False, False, False)

    cpu_temp = (
        cpu_package[0]
        if cpu_package
        else cpu_tctl[0]
        if cpu_tctl
        else round(sum(cpu_cores) / len(cpu_cores), 1)
        if cpu_cores
        else None
    )
    has_any = cpu_temp is not None or len(disk_temps) > 0
    return {
        "cpu_temp_c": cpu_temp,
        "disk_temps_c": disk_temps,
        "source": "LibreHardwareMonitor" if has_any else None,
    }


def _layer1_lhm_http(timeout_sec: float = 1.5) -> dict[str, Any]:
    lhm_url = os.environ.get("LHM_URL", "").strip()
    if not lhm_url:
        lhm_port = os.environ.get("LHM_PORT", "8085").strip() or "8085"
        lhm_url = f"http://127.0.0.1:{lhm_port}/data.json"
    try:
        req = urllib.request.Request(lhm_url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                return parse_lhm_json_tree(data)
    except Exception:
        pass
    return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}


def _layer2_lhm_wmi() -> dict[str, Any]:
    if platform.system().lower() != "windows":
        return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}

    ps_script = r"""
$out = @{ cpu_temp_c = $null; disk_temps_c = @() }
try {
  $sensors = Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Sensor -ErrorAction SilentlyContinue | Where-Object { $_.SensorType -eq 'Temperature' }
  $pkg = $null; $tctl = $null; $cores = @(); $disks = @()
  foreach ($s in $sensors) {
    $v = [double]$s.Value
    if ($v -lt 5 -or $v -gt 125) { continue }
    $name = [string]$s.Name
    $id = [string]$s.Identifier
    if ($id -match '/(nvme|hdd|sata|ata|scsi)/') {
      $disks += [math]::Round($v, 1)
    } elseif ($id -match 'cpu') {
      if ($name -match 'Package') { $pkg = [math]::Round($v, 1) }
      elseif ($name -match 'Tctl|Tdie|CCD1') { if ($null -eq $tctl) { $tctl = [math]::Round($v, 1) } }
      elseif ($name -match 'Core') { $cores += $v }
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
        res = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps_script],
            capture_output=True,
            text=True,
            timeout=3.5,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            parsed = json.loads(res.stdout.strip())
            cpu_t = _parse_celsius(parsed.get("cpu_temp_c"))
            raw_disks = parsed.get("disk_temps_c") or []
            if isinstance(raw_disks, (int, float)):
                raw_disks = [raw_disks]
            disk_ts = [t for t in (_parse_celsius(x) for x in raw_disks) if t is not None]
            if cpu_t is not None or disk_ts:
                return {"cpu_temp_c": cpu_t, "disk_temps_c": disk_ts, "source": "LibreHardwareMonitor"}
    except Exception:
        pass
    return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}


def _layer3_lhm_dll() -> dict[str, Any]:
    if platform.system().lower() != "windows":
        return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}

    dll_candidates = [
        os.environ.get("LHM_DLL_PATH", "").strip(),
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "libs", "LibreHardwareMonitorLib.dll"),
        os.path.join(os.getcwd(), "libs", "LibreHardwareMonitorLib.dll"),
    ]
    dll_path = next((p for p in dll_candidates if p and os.path.isfile(p)), None)
    if not dll_path:
        return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}

    try:
        import clr  # type: ignore

        clr.AddReference(dll_path)
        from LibreHardwareMonitor import Hardware  # type: ignore

        computer = Hardware.Computer()
        computer.IsCpuEnabled = True
        computer.IsStorageEnabled = True
        computer.Open()

        pkg = None
        tctl = None
        cores: list[float] = []
        disk_temps: list[float] = []

        try:
            for hw in computer.Hardware:
                hw.Update()
                hw_type = str(hw.HardwareType).lower()
                for sensor in hw.Sensors:
                    if str(sensor.SensorType).lower() != "temperature":
                        continue
                    val = _parse_celsius(sensor.Value)
                    if val is None:
                        continue
                    sname = str(sensor.Name).lower()
                    if "cpu" in hw_type:
                        if "package" in sname:
                            pkg = val
                        elif "tctl" in sname or "tdie" in sname:
                            tctl = tctl or val
                        elif "core" in sname:
                            cores.append(val)
                    elif "storage" in hw_type:
                        disk_temps.append(val)
        finally:
            computer.Close()

        cpu_temp = pkg if pkg is not None else tctl if tctl is not None else (
            round(sum(cores) / len(cores), 1) if cores else None
        )
        if cpu_temp is not None or disk_temps:
            return {
                "cpu_temp_c": cpu_temp,
                "disk_temps_c": disk_temps,
                "source": "LibreHardwareMonitor",
            }
    except Exception:
        pass
    return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}


def collect_hardware_sensors() -> dict[str, Any]:
    """
    Executa a cascata de coleta LibreHardwareMonitor (HTTP 8085 -> WMI -> DLL)
    com fallback seguro para sensores nativos do sistema.
    """
    for layer in (_layer1_lhm_http, _layer2_lhm_wmi, _layer3_lhm_dll):
        res = layer()
        if res.get("source") == "LibreHardwareMonitor":
            return res

    # Camada 4 — Fallback seguro (psutil / sensores nativos)
    if psutil is not None and hasattr(psutil, "sensors_temperatures"):
        try:
            temps = psutil.sensors_temperatures() or {}
            for entries in temps.values():
                if entries:
                    val = _parse_celsius(entries[0].current)
                    if val is not None:
                        return {"cpu_temp_c": val, "disk_temps_c": [], "source": "psutil"}
        except Exception:
            pass

    return {"cpu_temp_c": None, "disk_temps_c": [], "source": None}


def collect_disk_metrics(disk_temps_c: list[float] | None = None) -> dict[str, Any]:
    """
    Coleta uso de disco consolidado (Disk U/T) e detalhamento por partição,
    filtrando drives removíveis sem mídia, unidades ópticas (cdrom) e pseudo-filesystems.
    """
    temps = list(disk_temps_c or [])
    partitions: list[dict[str, Any]] = []

    if psutil is not None:
        seen_mounts: set[str] = set()
        for part in psutil.disk_partitions(all=False):
            fstype = (part.fstype or "").strip()
            opts = (part.opts or "").lower()
            if not fstype or fstype.lower() in PSEUDO_FSTYPES or "cdrom" in opts:
                continue
            mount = part.mountpoint.rstrip("\\") if platform.system().lower() == "windows" else part.mountpoint
            if not mount:
                mount = part.mountpoint
            if mount in seen_mounts:
                continue
            try:
                usage = psutil.disk_usage(part.mountpoint)
            except Exception:
                continue
            if usage.total <= 0:
                continue
            seen_mounts.add(mount)
            temp_val = temps[len(partitions)] if len(partitions) < len(temps) else None
            partitions.append(
                {
                    "mount": mount,
                    "fstype": fstype,
                    "used_bytes": int(usage.used),
                    "free_bytes": int(usage.free),
                    "total_bytes": int(usage.total),
                    "percent": round((usage.used / usage.total) * 100.0, 1),
                    "temp_c": temp_val,
                }
            )
    elif platform.system().lower() == "windows":
        ps_disk = r"""
$disks = @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction SilentlyContinue | ForEach-Object {
  if ($_.Size -and [double]$_.Size -gt 0) {
    $tot = [int64]$_.Size
    $free = [int64]$_.FreeSpace
    $used = [math]::Max([int64]0, [int64]($tot - $free))
    @{
      mount = [string]$_.DeviceID
      fstype = [string]$_.FileSystem
      used_bytes = $used
      free_bytes = $free
      total_bytes = $tot
      percent = [math]::Round(($used / [double]$tot) * 100.0, 1)
    }
  }
})
$disks | ConvertTo-Json -Compress
""".strip()
        try:
            res = subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps_disk],
                capture_output=True,
                text=True,
                timeout=4,
                check=False,
            )
            if res.returncode == 0 and res.stdout.strip():
                raw = json.loads(res.stdout.strip())
                items = raw if isinstance(raw, list) else [raw]
                for idx, item in enumerate(items):
                    if isinstance(item, dict) and item.get("total_bytes", 0) > 0:
                        item["temp_c"] = temps[idx] if idx < len(temps) else None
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

    total_bytes = sum(p["total_bytes"] for p in partitions)
    used_bytes = sum(p["used_bytes"] for p in partitions)
    free_bytes = sum(p["free_bytes"] for p in partitions)
    percent = round((used_bytes / total_bytes) * 100.0, 1) if total_bytes > 0 else None

    return {
        "disk_used_bytes": int(used_bytes),
        "disk_free_bytes": int(free_bytes),
        "disk_total_bytes": int(total_bytes),
        "disk_percent": percent,
        "disk_partitions": partitions,
    }


def _parse_value_and_unit(raw: Any) -> tuple[float | None, str]:
    if isinstance(raw, (int, float)):
        return round(float(raw), 2), ""
    if not isinstance(raw, str):
        return None, ""
    text = raw.strip()
    if not text or text == "-" or text.lower() == "n/a":
        return None, ""
    m = re.match(r"^(-?\d+(?:[.,]\d+)?)\s*(.*)$", text)
    if not m:
        return None, ""
    try:
        return round(float(m.group(1).replace(",", ".")), 2), m.group(2).strip()
    except ValueError:
        return None, ""


def _infer_sensor_category(hw: str, img: str, sensor_id: str, fallback: str) -> str:
    low_hw = hw.lower()
    low_img = img.lower()
    low_id = sensor_id.lower()
    # Prioriza SensorId e ImageURL explícitos (evita APU "Ryzen ... with Radeon Graphics" virar GPU)
    if "/cpu/" in low_id or "/intelcpu/" in low_id or "/amdcpu/" in low_id or "cpu.png" in low_img:
        return "CPU"
    if "/gpu" in low_id or any(k in low_img for k in ("nvidia", "ati", "gpu")):
        return "GPU"
    if "/ram/" in low_id or "ram.png" in low_img:
        return "RAM"
    if any(k in low_id for k in ("/nvme/", "/hdd/", "/sata/", "/ata/", "/scsi/")) or any(
        k in low_img for k in ("hdd.png", "ssd.png", "nvme.png")
    ):
        return "Disco"
    if "/nic/" in low_id or "nic.png" in low_img:
        return "Rede"
    if "/battery/" in low_id or "battery.png" in low_img:
        return "Bateria"
    if any(k in low_id for k in ("/lpc/", "/mainboard/", "/motherboard/")) or any(
        k in low_img for k in ("mainboard.png", "chip.png")
    ):
        return "Placa-mãe"
    if any(k in low_hw for k in ("amd ryzen", "intel core", "amd epyc", "intel xeon")):
        return "CPU"
    if any(k in low_hw for k in ("geforce", "rtx", "gtx", "radeon", "quadro", "iris xe", "uhd graphics")):
        return "GPU"
    if "memory" in low_hw:
        return "RAM"
    return fallback or "Placa-mãe"


def collect_full_machine_hardware() -> dict[str, Any]:
    """
    Coleta telemetria profunda da máquina (CPU + núcleos, RAM/Virtual, GPUs, Discos/SMART,
    Placa-mãe/Fans/Voltagens, Rede, Bateria e lista plana all_sensors), aproveitando
    LibreHardwareMonitor (HTTP 8085 -> WMI -> DLL) com fallback seguro para psutil.
    """
    import socket
    import time

    hw_basic = collect_hardware_sensors()
    disk_data = collect_disk_metrics(hw_basic.get("disk_temps_c"))
    all_sensors: list[dict[str, Any]] = []

    # Tenta ler árvore completa do LibreHardwareMonitor HTTP (porta 8085)
    lhm_url = os.environ.get("LHM_URL", "").strip() or f"http://127.0.0.1:{os.environ.get('LHM_PORT', '8085')}/data.json"
    lhm_active = hw_basic.get("source") == "LibreHardwareMonitor"
    try:
        req = urllib.request.Request(lhm_url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            if resp.status == 200:
                tree = json.loads(resp.read().decode("utf-8", errors="ignore"))
                seq = 0

                def walk_all(node: dict[str, Any], hw_name: str, hw_img: str, cat: str, group: str, depth: int) -> None:
                    nonlocal seq
                    text = str(node.get("Text", "")).strip()
                    img = str(node.get("ImageURL", "")).strip()
                    sid = str(node.get("SensorId", "")).strip()
                    children = node.get("Children") or []
                    is_group = text.lower() in {
                        "voltages", "temperatures", "fans", "controls", "loads",
                        "clocks", "powers", "data", "smalldata", "throughput", "levels",
                    }
                    is_leaf = not children and node.get("Value") is not None
                    next_hw, next_img, next_cat, next_grp = hw_name, hw_img, cat, group
                    if depth > 1 and not is_group and not is_leaf and text:
                        next_hw = text
                        next_img = img or hw_img
                        next_cat = _infer_sensor_category(text, next_img, sid, cat)
                        next_grp = ""
                    elif is_group:
                        next_grp = text
                    if is_leaf and text:
                        val, unit = _parse_value_and_unit(node.get("Value"))
                        vmin, _ = _parse_value_and_unit(node.get("Min"))
                        vmax, _ = _parse_value_and_unit(node.get("Max"))
                        seq += 1
                        all_sensors.append(
                            {
                                "id": sid or f"lhm-{seq}",
                                "hardware": next_hw or next_cat or "Sistema",
                                "categoria": _infer_sensor_category(next_hw, next_img, sid, next_cat),
                                "tipo": str(node.get("Type") or next_grp.rstrip("s") or "Data"),
                                "nome": text,
                                "valor_atual": val,
                                "valor_min": vmin,
                                "valor_max": vmax,
                                "unidade": unit,
                            }
                        )
                    for ch in children:
                        if isinstance(ch, dict):
                            walk_all(ch, next_hw, next_img, next_cat, next_grp, depth + 1)

                if isinstance(tree, dict):
                    walk_all(tree, "", "", "Placa-mãe", "", 0)
                    lhm_active = lhm_active or len(all_sensors) > 0
    except Exception:
        pass

    cpu_info: dict[str, Any] = {
        "model": platform.processor() or "CPU Local",
        "cores_logical": os.cpu_count() or 1,
        "total_load_pct": None,
        "temp_c": hw_basic.get("cpu_temp_c"),
        "clock_mhz": None,
        "max_clock_mhz": None,
        "power_w": None,
        "cores": [],
    }
    mem_info: dict[str, Any] = {
        "ram_used_bytes": 0,
        "ram_free_bytes": 0,
        "ram_total_bytes": 0,
        "ram_percent": 0.0,
        "virtual_used_bytes": None,
        "virtual_free_bytes": None,
        "virtual_total_bytes": None,
        "virtual_percent": None,
    }
    battery_info: dict[str, Any] = {"present": False, "status": "Ausente", "percent": None}
    uptime_sec = 0

    if psutil is not None:
        try:
            per_core = psutil.cpu_percent(interval=0.1, percpu=True)
            cpu_info["total_load_pct"] = round(sum(per_core) / len(per_core), 1) if per_core else 0.0
            freq = psutil.cpu_freq()
            if freq:
                cpu_info["clock_mhz"] = round(freq.current, 0)
                cpu_info["max_clock_mhz"] = round(freq.max, 0) if freq.max else None
            cpu_info["cores"] = [
                {"index": idx, "name": f"Core #{idx + 1}", "load_pct": round(v, 1), "temp_c": None, "clock_mhz": cpu_info["clock_mhz"]}
                for idx, v in enumerate(per_core)
            ]
            vm = psutil.virtual_memory()
            sw = psutil.swap_memory()
            mem_info.update(
                {
                    "ram_used_bytes": int(vm.used),
                    "ram_free_bytes": int(vm.available),
                    "ram_total_bytes": int(vm.total),
                    "ram_percent": round(float(vm.percent), 1),
                    "virtual_used_bytes": int(sw.used),
                    "virtual_free_bytes": int(sw.free),
                    "virtual_total_bytes": int(sw.total),
                    "virtual_percent": round(float(sw.percent), 1),
                }
            )
            uptime_sec = int(max(0, time.time() - psutil.boot_time()))
            bat = psutil.sensors_battery() if hasattr(psutil, "sensors_battery") else None
            if bat is not None:
                battery_info = {
                    "present": True,
                    "status": "Carregando" if bat.power_plugged else "Descarregando",
                    "percent": round(float(bat.percent), 1),
                    "estimated_minutes": int(bat.secsleft / 60) if bat.secsleft and bat.secsleft > 0 else None,
                }
        except Exception:
            pass

    return {
        "host": {
            "hostname": socket.gethostname(),
            "os": f"{platform.system()} {platform.release()}",
            "uptime_sec": uptime_sec,
        },
        "sensor_source": "LibreHardwareMonitor" if lhm_active else "psutil",
        "lhm_active": lhm_active,
        "cpu": cpu_info,
        "memory": mem_info,
        "disks": disk_data,
        "battery": battery_info,
        "all_sensors": all_sensors,
    }


if __name__ == "__main__":
    full = collect_full_machine_hardware()
    print(json.dumps(full, indent=2, ensure_ascii=False))
