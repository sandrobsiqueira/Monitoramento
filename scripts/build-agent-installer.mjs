import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { ensureLibreHardwareMonitorBundled } from './prepare-lhm.mjs';

const rootDir = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version || '1.1.9.7';
const versionParts = version.split('-')[0].split('.').slice(0, 4);
while (versionParts.length < 4) versionParts.push('0');
const winVersion = versionParts.join('.');

const cscPath = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
if (!fs.existsSync(cscPath)) {
  throw new Error(`Compilador C# (.NET Framework) não encontrado em ${cscPath}`);
}

function runStep(label, command, args) {
  console.log(`\n==> ${label}`);
  execFileSync(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
  });
}

// 1. Preparar LibreHardwareMonitor embutido, ícone, frontend Vite e backend empacotado
const lhmSourceDir = await ensureLibreHardwareMonitorBundled();
runStep('Gerando ícone do aplicativo', process.execPath, ['scripts/generate-icon.mjs']);
runStep('Compilando frontend (Vite)', 'cmd.exe', ['/c', 'npm.cmd run build']);
runStep('Empacotando backend e runtime Node.js', process.execPath, ['scripts/build-server.mjs']);

const releaseDir = path.join(rootDir, 'release');
const portableDir = path.join(releaseDir, 'NetPulse-Local-Agent-Portable');
const stagingDir = path.join(releaseDir, '_staging_agent');
const iconPath = path.join(rootDir, 'build', 'icon.ico');

fs.rmSync(portableDir, { recursive: true, force: true });
fs.rmSync(stagingDir, { recursive: true, force: true });
fs.mkdirSync(portableDir, { recursive: true });
fs.mkdirSync(stagingDir, { recursive: true });

function writeAssemblyInfo(filePath, title, description) {
  const content = `using System.Reflection;
[assembly: AssemblyTitle("${title}")]
[assembly: AssemblyDescription("${description}")]
[assembly: AssemblyProduct("System Monitor — NetPulse Local Agent")]
[assembly: AssemblyCompany("Sandro B. Siqueira")]
[assembly: AssemblyCopyright("© 2026 Sandro B. Siqueira")]
[assembly: AssemblyVersion("${winVersion}")]
[assembly: AssemblyFileVersion("${winVersion}")]
[assembly: AssemblyInformationalVersion("${version}")]
`;
  fs.writeFileSync(filePath, '\uFEFF' + content, 'utf8');
}

const agentInfo = path.join(stagingDir, 'AssemblyInfoAgent.cs');
const uninstallerInfo = path.join(stagingDir, 'AssemblyInfoAgentUninstaller.cs');
const setupInfo = path.join(stagingDir, 'AssemblyInfoAgentSetup.cs');

writeAssemblyInfo(agentInfo, 'NetPulseLocalAgent', 'System Monitor — Agente Cliente NetPulse Local (Porta 3010)');
writeAssemblyInfo(uninstallerInfo, 'UninstallNetPulseAgent', 'Desinstalador do System Monitor (NetPulse Local Agent)');
writeAssemblyInfo(setupInfo, 'NetPulse Local Agent Setup', 'Instalador do System Monitor (NetPulse Local Agent)');

// 2. Compilar NetPulseLocalAgent.exe e UninstallNetPulseAgent.exe
const agentExe = path.join(portableDir, 'NetPulseLocalAgent.exe');
const uninstallerExe = path.join(portableDir, 'UninstallNetPulseAgent.exe');

runStep('Compilando NetPulseLocalAgent.exe (porta 3010, --start-maximized, --minimized)', cscPath, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${iconPath}`,
  `/out:${agentExe}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  path.join(rootDir, 'installer', 'NetPulseAgentLauncher.cs'),
  agentInfo,
]);

runStep('Compilando UninstallNetPulseAgent.exe', cscPath, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${iconPath}`,
  `/out:${uninstallerExe}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  path.join(rootDir, 'installer', 'NetPulseAgentUninstaller.cs'),
  uninstallerInfo,
]);

// 3. Montar pasta portátil completa (release/NetPulse-Local-Agent-Portable)
console.log('\n==> Montando pacote portátil em release/NetPulse-Local-Agent-Portable...');
fs.copyFileSync(iconPath, path.join(portableDir, 'icon.ico'));
fs.copyFileSync(
  path.join(rootDir, 'scripts', 'configure-firewall.ps1'),
  path.join(portableDir, 'configure-firewall.ps1'),
);
fs.copyFileSync(
  path.join(rootDir, 'scripts', 'setup-lhm-task.ps1'),
  path.join(portableDir, 'setup-lhm-task.ps1'),
);
fs.cpSync(lhmSourceDir, path.join(portableDir, 'tools', 'LibreHardwareMonitor'), { recursive: true });
fs.cpSync(path.join(rootDir, 'dist'), path.join(portableDir, 'dist'), { recursive: true });
fs.cpSync(path.join(rootDir, 'dist-server'), path.join(portableDir, 'server'), { recursive: true });

// 4. Compactar payload do agente
const payloadZip = path.join(stagingDir, 'agent-payload.zip');
runStep('Compactando agent-payload.zip', 'powershell.exe', [
  '-NoProfile',
  '-Command',
  `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${portableDir}', '${payloadZip}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
]);

// 5. Compilar o instalador único auto-contido do agente
const installerFileName = `NetPulse-Local-Agent-Setup-${version}.exe`;
const installerOutPath = path.join(releaseDir, installerFileName);
if (fs.existsSync(installerOutPath)) fs.unlinkSync(installerOutPath);

runStep(`Compilando instalador do cliente ${installerFileName}`, cscPath, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${iconPath}`,
  `/resource:${payloadZip},NetPulseAgentPayload.zip`,
  `/out:${installerOutPath}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  '/r:System.IO.Compression.dll',
  '/r:System.IO.Compression.FileSystem.dll',
  path.join(rootDir, 'installer', 'NetPulseAgentSetup.cs'),
  setupInfo,
]);

fs.rmSync(stagingDir, { recursive: true, force: true });

if (!fs.existsSync(installerOutPath)) {
  throw new Error(`Instalador do agente não foi gerado em ${installerOutPath}`);
}

const sizeMb = (fs.statSync(installerOutPath).size / (1024 * 1024)).toFixed(2);
console.log(`\n=============================================================`);
console.log(`System Monitor (NetPulseLocalAgent) gerado com sucesso!`);
console.log(`  Executável cliente: ${agentExe}`);
console.log(`  Instalador (.exe):  ${installerOutPath} (${sizeMb} MB)`);
console.log(`  Pasta portátil:     ${portableDir}`);
console.log(`=============================================================`);
