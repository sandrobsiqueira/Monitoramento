#!/usr/bin/env python3
"""
NetPulse Local — Motor Nativo de Varredura ARP de Alta Velocidade (Streaming NDJSON)

- Windows: API nativa Win32 `ctypes.windll.iphlpapi.SendARP` + `ThreadPoolExecutor`
  (zero dependência de Nmap/Npcap, milissegundos por IP, baixíssimo uso de CPU/RAM).
- Linux/Outros: sondagem paralela leve + leitura de `/proc/net/arp`.
- Cancelamento instantâneo via `threading.Event` ao receber "STOP" ou EOF no stdin.
- Emite eventos NDJSON em tempo real no stdout:
    {"type": "start", "total": N, "max_workers": W, "engine": "win32_sendarp"}
    {"type": "device", "ip": "192.168.1.1", "mac": "AA:BB:CC:DD:EE:FF"}
    {"type": "progress", "checked": C, "total": N, "found": F}
    {"type": "done", "checked": C, "total": N, "found": F, "interrupted": false}
"""

from __future__ import annotations

import argparse
import concurrent.futures
import ctypes
import ipaddress
import json
import os
import platform
import socket
import struct
import subprocess
import sys
import threading
import time
from typing import Iterable

MAX_HOSTS_LIMIT = 65536
PROGRESS_INTERVAL_SEC = 0.22
PROGRESS_BATCH_STEP = 16


def _emit(payload: dict) -> None:
    try:
        sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
        sys.stdout.flush()
    except BrokenPipeError:
        os._exit(0)


def _start_stdin_cancel_watcher(cancel_event: threading.Event) -> None:
    def watch() -> None:
        try:
            for line in sys.stdin:
                if line.strip().upper() == "STOP":
                    cancel_event.set()
                    return
        except Exception:
            pass
        # Se stdin for fechado pelo processo pai, sinaliza cancelamento imediato
        cancel_event.set()

    t = threading.Thread(target=watch, daemon=True)
    t.start()


def _build_ip_list(
    mode: str,
    subnet: str | None,
    ip_start: str | None,
    ip_end: str | None,
) -> list[str]:
    if mode == "faixa":
        if not ip_start or not ip_end:
            raise ValueError("IP inicial e IP final são obrigatórios no modo faixa.")
        start = ipaddress.IPv4Address(ip_start.strip())
        end = ipaddress.IPv4Address(ip_end.strip())
        if int(start) > int(end):
            raise ValueError("IP inicial deve ser menor ou igual ao IP final.")
        count = int(end) - int(start) + 1
        if count > MAX_HOSTS_LIMIT:
            raise ValueError(f"Faixa excede o limite máximo seguro de {MAX_HOSTS_LIMIT} hosts.")
        return [str(ipaddress.IPv4Address(addr)) for addr in range(int(start), int(end) + 1)]

    if not subnet:
        raise ValueError("Sub-rede CIDR ou máscara não informada.")

    # Aceita tanto "10.81.0.0/20" quanto "10.81.0.0/255.255.240.0" com strict=False
    net = ipaddress.IPv4Network(subnet.strip(), strict=False)
    if net.prefixlen < 8 or net.prefixlen > 30:
        raise ValueError("Prefixo de sub-rede deve estar entre /8 e /30.")

    total_hosts = max(0, net.num_addresses - 2)
    if total_hosts > MAX_HOSTS_LIMIT:
        # Limite seguro por varredura contínua
        total_hosts = MAX_HOSTS_LIMIT
    first = int(net.network_address) + 1
    return [str(ipaddress.IPv4Address(first + i)) for i in range(total_hosts)]


def _is_usable_mac(mac_bytes: bytes) -> bool:
    if len(mac_bytes) != 6:
        return False
    if mac_bytes == b"\x00\x00\x00\x00\x00\x00" or mac_bytes == b"\xff\xff\xff\xff\xff\xff":
        return False
    # Ignora multicast (bit 0 do primeiro octeto)
    if (mac_bytes[0] & 0x01) != 0:
        return False
    return True


def _run_windows_sendarp(ips: list[str], max_workers: int, cancel_event: threading.Event) -> None:
    iphlpapi = ctypes.windll.iphlpapi
    send_arp = iphlpapi.SendARP
    send_arp.argtypes = [
        ctypes.c_uint32,
        ctypes.c_uint32,
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_ulong),
    ]
    send_arp.restype = ctypes.c_uint32

    total = len(ips)
    emit_lock = threading.Lock()
    checked = 0
    found = 0
    last_progress_ts = time.monotonic()

    _emit({"type": "start", "total": total, "max_workers": max_workers, "engine": "win32_sendarp"})

    def probe_one(ip_str: str) -> None:
        nonlocal checked, found, last_progress_ts
        if cancel_event.is_set():
            return

        mac_formatted: str | None = None
        try:
            dest_ip = struct.unpack("<I", socket.inet_aton(ip_str))[0]
            mac_buf = (ctypes.c_ubyte * 8)()
            mac_len = ctypes.c_ulong(6)
            ret = send_arp(dest_ip, 0, ctypes.byref(mac_buf), ctypes.byref(mac_len))
            if ret == 0 and mac_len.value == 6:
                raw_bytes = bytes(mac_buf[:6])
                if _is_usable_mac(raw_bytes):
                    mac_formatted = ":".join(f"{b:02X}" for b in raw_bytes)
        except Exception:
            mac_formatted = None

        now = time.monotonic()
        with emit_lock:
            checked += 1
            if mac_formatted:
                found += 1
                _emit({"type": "device", "ip": ip_str, "mac": mac_formatted})
            if (
                checked == total
                or checked % PROGRESS_BATCH_STEP == 0
                or (now - last_progress_ts) >= PROGRESS_INTERVAL_SEC
            ):
                last_progress_ts = now
                _emit({"type": "progress", "checked": checked, "total": total, "found": found})

    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
        # Submete em blocos para cancelamento instantâneo mesmo em /16
        chunk_size = max(max_workers * 4, 256)
        for offset in range(0, total, chunk_size):
            if cancel_event.is_set():
                break
            batch = ips[offset : offset + chunk_size]
            futures = [executor.submit(probe_one, ip) for ip in batch]
            for fut in concurrent.futures.as_completed(futures):
                if cancel_event.is_set():
                    for pending in futures:
                        pending.cancel()
                    break
                try:
                    fut.result()
                except Exception:
                    pass

    _emit(
        {
            "type": "done",
            "checked": checked,
            "total": total,
            "found": found,
            "interrupted": cancel_event.is_set(),
        }
    )


def _read_linux_arp_map() -> dict[str, str]:
    table: dict[str, str] = {}
    try:
        with open("/proc/net/arp", "r", encoding="utf-8", errors="ignore") as fh:
            lines = fh.readlines()[1:]
        for line in lines:
            parts = line.split()
            if len(parts) >= 4:
                ip, mac = parts[0], parts[3].upper()
                if len(mac) == 17 and mac != "00:00:00:00:00:00":
                    table[ip] = mac
    except Exception:
        pass
    return table


def _run_posix_fallback(ips: list[str], max_workers: int, cancel_event: threading.Event) -> None:
    total = len(ips)
    emit_lock = threading.Lock()
    checked = 0
    found = 0
    seen_ips: set[str] = set()
    last_progress_ts = time.monotonic()

    _emit({"type": "start", "total": total, "max_workers": max_workers, "engine": "posix_arp"})

    def probe_one(ip_str: str) -> None:
        nonlocal checked, found, last_progress_ts
        if cancel_event.is_set():
            return
        try:
            # Dispara resolução ARP leve sem shell
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.05)
            try:
                s.sendto(b"", (ip_str, 9))
            except Exception:
                pass
            finally:
                s.close()
        except Exception:
            pass

        if not cancel_event.is_set():
            try:
                subprocess.run(
                    ["ping", "-c", "1", "-W", "1", ip_str],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=1.2,
                    check=False,
                )
            except Exception:
                pass

        now = time.monotonic()
        with emit_lock:
            checked += 1
            if (
                checked == total
                or checked % PROGRESS_BATCH_STEP == 0
                or (now - last_progress_ts) >= PROGRESS_INTERVAL_SEC
            ):
                arp_map = _read_linux_arp_map()
                for ip_k, mac_v in arp_map.items():
                    if ip_k not in seen_ips and ip_k in ips_set:
                        seen_ips.add(ip_k)
                        found += 1
                        _emit({"type": "device", "ip": ip_k, "mac": mac_v})
                last_progress_ts = now
                _emit({"type": "progress", "checked": checked, "total": total, "found": found})

    ips_set = set(ips)
    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
        chunk_size = max(max_workers * 4, 256)
        for offset in range(0, total, chunk_size):
            if cancel_event.is_set():
                break
            batch = ips[offset : offset + chunk_size]
            futures = [executor.submit(probe_one, ip) for ip in batch]
            for fut in concurrent.futures.as_completed(futures):
                if cancel_event.is_set():
                    for pending in futures:
                        pending.cancel()
                    break

    # Leitura final da tabela ARP
    arp_map = _read_linux_arp_map()
    for ip_k, mac_v in arp_map.items():
        if ip_k not in seen_ips and ip_k in ips_set:
            seen_ips.add(ip_k)
            found += 1
            _emit({"type": "device", "ip": ip_k, "mac": mac_v})

    _emit(
        {
            "type": "done",
            "checked": checked,
            "total": total,
            "found": found,
            "interrupted": cancel_event.is_set(),
        }
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="NetPulse Fast Native ARP Scanner")
    parser.add_argument("--mode", choices=["cidr", "faixa"], default="cidr")
    parser.add_argument("--subnet", default="")
    parser.add_argument("--ip-start", default="")
    parser.add_argument("--ip-end", default="")
    parser.add_argument("--workers", type=int, default=64)
    args = parser.parse_args()

    max_workers = max(8, min(128, int(args.workers)))
    cancel_event = threading.Event()
    _start_stdin_cancel_watcher(cancel_event)

    try:
        ips = _build_ip_list(args.mode, args.subnet, args.ip_start, args.ip_end)
    except Exception as exc:
        _emit({"type": "error", "error": str(exc)})
        return 1

    if platform.system().lower() == "windows":
        _run_windows_sendarp(ips, max_workers, cancel_event)
    else:
        _run_posix_fallback(ips, max_workers, cancel_event)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
