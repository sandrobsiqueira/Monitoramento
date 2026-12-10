#Requires -Version 5.1
<#
.SYNOPSIS
  Configura de forma idempotente as regras de Entrada e Saída do Firewall do Windows
  para o NetPulse Local (Servidor porta 3000) e System Monitor / NetPulseLocalAgent.exe (porta 3010).

  Regras aplicadas (Entrada e Saída):
    - TCP 443  (HTTPS / conexão segura com o Servidor NetPulse)
    - TCP 3000 (Servidor NetPulse Local)
    - TCP 3010 (System Monitor — NetPulseLocalAgent.exe)
    - TCP 8085 restrito a loopback 127.0.0.1 (LibreHardwareMonitor Web Server)
    - UDP 161  (SNMP)
    - ICMPv4   (Ping)
#>

param(
    [switch]$Silent
)

$ErrorActionPreference = 'Stop'

function Test-IsAdmin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-IsAdmin)) {
    if (-not $Silent) {
        Write-Warning "Este script precisa ser executado como Administrador para configurar o Firewall do Windows."
    }
    exit 1
}

function Set-IdempotentRule {
    param(
        [string]$Name,
        [string]$Direction,
        [string]$Protocol,
        [string]$LocalPort = '',
        [string]$RemotePort = '',
        [string]$LocalIp = '',
        [string]$RemoteIp = ''
    )

    # Remove regra existente com o mesmo nome para garantir idempotência (sem duplicatas)
    & netsh.exe advfirewall firewall delete rule name="$Name" 2>$null | Out-Null

    $args = @(
        'advfirewall', 'firewall', 'add', 'rule',
        "name=$Name",
        "dir=$Direction",
        'action=allow',
        "protocol=$Protocol",
        'profile=any',
        'enable=yes'
    )

    if ($LocalPort)  { $args += "localport=$LocalPort" }
    if ($RemotePort) { $args += "remoteport=$RemotePort" }
    if ($LocalIp)    { $args += "localip=$LocalIp" }
    if ($RemoteIp)   { $args += "remoteip=$RemoteIp" }

    & netsh.exe @args | Out-Null
    if (-not $Silent) {
        Write-Host "[OK] Regra configurada: $Name ($Direction / $Protocol)"
    }
}

# 1. TCP 443 (HTTPS Servidor NetPulse)
Set-IdempotentRule -Name "NetPulse Local - TCP 443 (Entrada)" -Direction "in"  -Protocol "TCP" -LocalPort "443"
Set-IdempotentRule -Name "NetPulse Local - TCP 443 (Saida)"   -Direction "out" -Protocol "TCP" -RemotePort "443"

# 2. TCP 3000 (Servidor NetPulse Local)
Set-IdempotentRule -Name "NetPulse Local - TCP 3000 (Entrada)" -Direction "in"  -Protocol "TCP" -LocalPort "3000"
Set-IdempotentRule -Name "NetPulse Local - TCP 3000 (Saida)"   -Direction "out" -Protocol "TCP" -RemotePort "3000"

# 3. TCP 3010 (System Monitor — NetPulseLocalAgent.exe)
Set-IdempotentRule -Name "NetPulse Local Agent - TCP 3010 (Entrada)" -Direction "in"  -Protocol "TCP" -LocalPort "3010"
Set-IdempotentRule -Name "NetPulse Local Agent - TCP 3010 (Saida)"   -Direction "out" -Protocol "TCP" -RemotePort "3010"

# 4. TCP 8085 restrito a loopback 127.0.0.1 (LibreHardwareMonitor)
Set-IdempotentRule -Name "NetPulse Local - LHM TCP 8085 Loopback (Entrada)" -Direction "in"  -Protocol "TCP" -LocalPort "8085" -LocalIp "127.0.0.1" -RemoteIp "127.0.0.1"
Set-IdempotentRule -Name "NetPulse Local - LHM TCP 8085 Loopback (Saida)"   -Direction "out" -Protocol "TCP" -RemotePort "8085" -LocalIp "127.0.0.1" -RemoteIp "127.0.0.1"

# 5. UDP 161 (SNMP)
Set-IdempotentRule -Name "NetPulse Local - SNMP UDP 161 (Entrada)" -Direction "in"  -Protocol "UDP" -LocalPort "161"
Set-IdempotentRule -Name "NetPulse Local - SNMP UDP 161 (Saida)"   -Direction "out" -Protocol "UDP" -RemotePort "161"

# 6. ICMPv4 (Ping)
Set-IdempotentRule -Name "NetPulse Local - ICMPv4 Ping (Entrada)" -Direction "in"  -Protocol "icmpv4:8,any"
Set-IdempotentRule -Name "NetPulse Local - ICMPv4 Ping (Saida)"   -Direction "out" -Protocol "icmpv4:8,any"

if (-not $Silent) {
    Write-Host "`nTodas as regras de Firewall do NetPulse Local foram aplicadas com sucesso!" -ForegroundColor Green
}
exit 0
