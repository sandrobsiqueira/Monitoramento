#Requires -Version 5.1
<#
.SYNOPSIS
  Cria/atualiza e inicia a Tarefa Agendada elevada "NetPulse_LibreHardwareMonitor"
  para executar o LibreHardwareMonitor em modo silencioso (porta 127.0.0.1:8085)
  com privilégios mais altos (HIGHEST) sem exibir prompts de UAC no boot/logon.
#>

param(
    [string]$InstallDir = '',
    [switch]$Uninstall,
    [switch]$Silent
)

$ErrorActionPreference = 'Stop'
$TaskName = 'NetPulse_LibreHardwareMonitor'

function Test-IsAdmin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-IsAdmin)) {
    if (-not $Silent) {
        Write-Warning "Este script precisa ser executado como Administrador para gerenciar a tarefa agendada $TaskName."
    }
    exit 1
}

if ($Uninstall) {
    try {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Out-Null
    } catch {}
    try {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
    } catch {
        & schtasks.exe /Delete /TN $TaskName /F 2>$null | Out-Null
    }
    if (-not $Silent) {
        Write-Host "[OK] Tarefa agendada $TaskName removida." -ForegroundColor Green
    }
    exit 0
}

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $InstallDir = Split-Path -Parent $MyInvocation.MyCommand.Path
}

$LhmDir = Join-Path $InstallDir 'tools\LibreHardwareMonitor'
$LhmExe = Join-Path $LhmDir 'LibreHardwareMonitor.exe'
$LhmCfg = Join-Path $LhmDir 'LibreHardwareMonitor.config'

if (-not (Test-Path $LhmExe)) {
    if (-not $Silent) {
        Write-Warning "LibreHardwareMonitor.exe não encontrado em $LhmExe."
    }
    exit 2
}

# Garante configuração pré-definida caso não exista
if (-not (Test-Path $LhmCfg)) {
    $defaultXml = @"
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <appSettings>
    <add key="runWebServerMenuItem" value="true" />
    <add key="listenerIp" value="127.0.0.1" />
    <add key="listenerPort" value="8085" />
    <add key="authenticationEnabled" value="false" />
    <add key="startMinMenuItem" value="true" />
    <add key="minTrayMenuItem" value="true" />
    <add key="minCloseMenuItem" value="true" />
    <add key="runOnWindowsStartupMenuItem" value="false" />
    <add key="temperatureUnit" value="0" />
    <add key="mainboardMenuItem" value="true" />
    <add key="cpuMenuItem" value="true" />
    <add key="ramMenuItem" value="true" />
    <add key="gpuMenuItem" value="true" />
    <add key="controllerMenuItem" value="true" />
    <add key="hddMenuItem" value="true" />
    <add key="nicMenuItem" value="true" />
    <add key="psuMenuItem" value="true" />
    <add key="batteryMenuItem" value="true" />
  </appSettings>
</configuration>
"@
    Set-Content -Path $LhmCfg -Value $defaultXml -Encoding UTF8
}

# Remove tarefa anterior (idempotente)
try {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
} catch {
    & schtasks.exe /Delete /TN $TaskName /F 2>$null | Out-Null
}

# Cria tarefa agendada elevada (HIGHEST) rodando no boot e logon, oculta, sem limite de tempo
$action = New-ScheduledTaskAction -Execute $LhmExe -WorkingDirectory $LhmDir
$triggerStartup = New-ScheduledTaskTrigger -AtStartup
$triggerLogon = New-ScheduledTaskTrigger -AtLogOn
$principal = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -Hidden

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger @($triggerStartup, $triggerLogon) `
    -Principal $principal `
    -Settings $settings `
    -Description 'Executa o LibreHardwareMonitor em modo silencioso (127.0.0.1:8085) para telemetria do NetPulse Local System Monitor.' `
    -Force | Out-Null

# Inicia imediatamente a tarefa em segundo plano
try {
    Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
} catch {
    & schtasks.exe /Run /TN $TaskName 2>$null | Out-Null
}

if (-not $Silent) {
    Write-Host "[OK] Tarefa agendada $TaskName criada (HIGHEST) e iniciada silenciosamente." -ForegroundColor Green
}
exit 0
