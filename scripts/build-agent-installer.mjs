import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const rootDir = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version || '2.0.0';
const winVersion = `${version.split('-')[0]}.0`;

const cscPath = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
if (!fs.existsSync(cscPath)) {
  throw new Error(`Compilador C# (.NET Framework) não encontrado em ${cscPath}`);
}

function runStep(label, command, args) {
  console.log(`\n==> ${label}`);
  execFileSync(command, args, { cwd: rootDir, stdio: 'inherit' });
}

// 1. Garantir LibreHardwareMonitorLib (.NET Framework 4.7.2) + ícone + frontend + backend
runStep('Verificando LibreHardwareMonitorLib oficial', process.execPath, [
  'scripts/fetch-librehardwaremonitor.mjs',
]);
runStep('Gerando ícone do aplicativo', process.execPath, ['scripts/generate-icon.mjs']);
runStep('Compilando frontend (Vite)', 'cmd.exe', ['/c', 'npm.cmd run build']);
runStep('Empacotando backend e runtime Node.js', process.execPath, ['scripts/build-server.mjs']);

const vendorLhmDir = path.join(rootDir, 'vendor', 'librehardwaremonitor');
const lhmDllPath = path.join(vendorLhmDir, 'LibreHardwareMonitorLib.dll');
if (!fs.existsSync(lhmDllPath)) {
  throw new Error(`LibreHardwareMonitorLib.dll não encontrada em ${vendorLhmDir}`);
}

const releaseDir = path.join(rootDir, 'release');
const portableDir = path.join(releaseDir, 'NetPulse-Client-Agent-Portable');
const stagingDir = path.join(releaseDir, '_staging_agent');
const stagePortableDir = path.join(stagingDir, 'portable');
const hardwareDir = path.join(stagePortableDir, 'hardware');
const iconPath = path.join(rootDir, 'build', 'icon.ico');
const manifestPath = path.join(rootDir, 'installer', 'NetPulseAgent.manifest');

fs.rmSync(stagingDir, { recursive: true, force: true });
fs.mkdirSync(hardwareDir, { recursive: true });

function writeAssemblyInfo(filePath, title, description) {
  const content = `using System.Reflection;
[assembly: AssemblyTitle("${title}")]
[assembly: AssemblyDescription("${description}")]
[assembly: AssemblyProduct("NetPulse Client Agent")]
[assembly: AssemblyCompany("Sandro B. Siqueira")]
[assembly: AssemblyCopyright("© 2026 Sandro B. Siqueira")]
[assembly: AssemblyVersion("${winVersion}")]
[assembly: AssemblyFileVersion("${winVersion}")]
[assembly: AssemblyInformationalVersion("${version}")]
`;
  fs.writeFileSync(filePath, '\uFEFF' + content, 'utf8');
}

const probeInfo = path.join(stagingDir, 'AssemblyInfoProbe.cs');
const launcherInfo = path.join(stagingDir, 'AssemblyInfoAgentLauncher.cs');
const uninstallerInfo = path.join(stagingDir, 'AssemblyInfoAgentUninstaller.cs');
const setupInfo = path.join(stagingDir, 'AssemblyInfoAgentSetup.cs');

writeAssemblyInfo(probeInfo, 'NetPulse Hardware Probe', 'Coletor de Sensores LibreHardwareMonitor');
writeAssemblyInfo(launcherInfo, 'NetPulse Client Agent', 'Agente Cliente de Monitoramento Total de Hardware e Rede');
writeAssemblyInfo(uninstallerInfo, 'Desinstalador NetPulse Client Agent', 'Desinstalador do NetPulse Client Agent');
writeAssemblyInfo(setupInfo, 'Instalador NetPulse Client Agent', 'Assistente de Instalação do NetPulse Client Agent');

// 2. Copiar DLLs oficiais do LibreHardwareMonitor e compilar NetPulseHardwareProbe.exe
console.log('\n==> Empacotando LibreHardwareMonitorLib e compilando NetPulseHardwareProbe.exe...');
for (const file of fs.readdirSync(vendorLhmDir)) {
  if (/\.(dll|sys)$/i.test(file)) {
    fs.copyFileSync(path.join(vendorLhmDir, file), path.join(hardwareDir, file));
  }
}

const probeExe = path.join(hardwareDir, 'NetPulseHardwareProbe.exe');
runStep('Compilando NetPulseHardwareProbe.exe (LibreHardwareMonitorLib)', cscPath, [
  '/nologo',
  '/target:exe',
  '/optimize+',
  '/codepage:65001',
  `/out:${probeExe}`,
  `/r:${lhmDllPath}`,
  path.join(rootDir, 'installer', 'NetPulseHardwareProbe.cs'),
  probeInfo,
]);

// 3. Compilar NetPulseAgent.exe e UninstallNetPulseAgent.exe
const agentExe = path.join(stagePortableDir, 'NetPulseAgent.exe');
const uninstallerExe = path.join(stagePortableDir, 'UninstallNetPulseAgent.exe');

runStep('Compilando NetPulseAgent.exe', cscPath, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${iconPath}`,
  `/out:${agentExe}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  path.join(rootDir, 'installer', 'NetPulseAgentLauncher.cs'),
  launcherInfo,
]);

runStep('Compilando UninstallNetPulseAgent.exe', cscPath, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${iconPath}`,
  `/win32manifest:${manifestPath}`,
  `/out:${uninstallerExe}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  path.join(rootDir, 'installer', 'NetPulseAgentUninstaller.cs'),
  uninstallerInfo,
]);

// 4. Montar pacote portátil completo do Agente Cliente no staging
console.log('\n==> Montando pacote portátil do Agente Cliente...');
fs.copyFileSync(iconPath, path.join(stagePortableDir, 'icon.ico'));
fs.cpSync(path.join(rootDir, 'dist'), path.join(stagePortableDir, 'dist'), { recursive: true });
fs.cpSync(path.join(rootDir, 'dist-server'), path.join(stagePortableDir, 'server'), { recursive: true });

// 5. Compactar payload.zip
const payloadZip = path.join(stagingDir, 'payload-agent.zip');
runStep('Compactando payload-agent.zip', 'powershell.exe', [
  '-NoProfile',
  '-Command',
  `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${stagePortableDir}', '${payloadZip}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
]);

// 6. Compilar o instalador único auto-contido do Cliente (com UAC para Firewall e Tarefa Agendada elevada)
const installerFileName = `NetPulse-Agent-Setup-${version}.exe`;
const installerOutPath = path.join(releaseDir, installerFileName);
if (fs.existsSync(installerOutPath)) fs.unlinkSync(installerOutPath);

runStep(`Compilando instalador único do Cliente ${installerFileName}`, cscPath, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${iconPath}`,
  `/win32manifest:${manifestPath}`,
  `/resource:${payloadZip},NetPulseAgentPayload.zip`,
  `/out:${installerOutPath}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  '/r:System.IO.Compression.dll',
  '/r:System.IO.Compression.FileSystem.dll',
  path.join(rootDir, 'installer', 'NetPulseAgentSetup.cs'),
  setupInfo,
]);

// 6b. Salvar pacote portátil .zip pronto para distribuição
const portableZipPath = path.join(releaseDir, `NetPulse-Client-Agent-Portable-${version}.zip`);
if (fs.existsSync(portableZipPath)) fs.unlinkSync(portableZipPath);
fs.copyFileSync(payloadZip, portableZipPath);

// 7. Atualizar pasta portátil (com fallback se NetPulseAgent.exe estiver em execução)
let finalPortableDir = portableDir;
try {
  fs.rmSync(portableDir, { recursive: true, force: true });
  fs.cpSync(stagePortableDir, portableDir, { recursive: true });
} catch (err) {
  finalPortableDir = path.join(releaseDir, `NetPulse-Client-Agent-Portable-${version}`);
  console.warn(
    `\n[AVISO] A pasta ${portableDir} está em uso (feche NetPulseAgent.exe se quiser sobrescrevê-la).`,
  );
  console.warn(`        Salvando a versão portátil atualizada em: ${finalPortableDir}`);
  fs.rmSync(finalPortableDir, { recursive: true, force: true });
  fs.cpSync(stagePortableDir, finalPortableDir, { recursive: true });
}

fs.rmSync(stagingDir, { recursive: true, force: true });

const sizeMb = (fs.statSync(installerOutPath).size / (1024 * 1024)).toFixed(2);
const zipSizeMb = (fs.statSync(portableZipPath).size / (1024 * 1024)).toFixed(2);
console.log(`\n=============================================================`);
console.log(`Instalador e versão portátil do Cliente gerados com sucesso!`);
console.log(`  Instalador (.exe): ${installerOutPath} (${sizeMb} MB)`);
console.log(`  Portátil (.zip):   ${portableZipPath} (${zipSizeMb} MB)`);
console.log(`  Pasta portátil:    ${finalPortableDir}`);
console.log(`=============================================================`);
