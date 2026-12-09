import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const rootDir = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version || '1.0.0';
const winVersion = `${version.split('-')[0]}.0`;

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

// 1. Gerar ícone, frontend Vite e backend empacotado
runStep('Gerando ícone do aplicativo', process.execPath, ['scripts/generate-icon.mjs']);
runStep('Compilando frontend (Vite)', 'cmd.exe', ['/c', 'npm.cmd run build']);
runStep('Empacotando backend e runtime Node.js', process.execPath, ['scripts/build-server.mjs']);

const releaseDir = path.join(rootDir, 'release');
const portableDir = path.join(releaseDir, 'NetPulse-Local-Portable');
const stagingDir = path.join(releaseDir, '_staging');
const iconPath = path.join(rootDir, 'build', 'icon.ico');

fs.rmSync(portableDir, { recursive: true, force: true });
fs.rmSync(stagingDir, { recursive: true, force: true });
fs.mkdirSync(portableDir, { recursive: true });
fs.mkdirSync(stagingDir, { recursive: true });

// 2. Gerar AssemblyInfo com metadados de versão do package.json
function writeAssemblyInfo(filePath, title, description) {
  const content = `using System.Reflection;
[assembly: AssemblyTitle("${title}")]
[assembly: AssemblyDescription("${description}")]
[assembly: AssemblyProduct("NetPulse Local")]
[assembly: AssemblyCompany("Sandro B. Siqueira")]
[assembly: AssemblyCopyright("© 2026 Sandro B. Siqueira")]
[assembly: AssemblyVersion("${winVersion}")]
[assembly: AssemblyFileVersion("${winVersion}")]
[assembly: AssemblyInformationalVersion("${version}")]
`;
  fs.writeFileSync(filePath, '\uFEFF' + content, 'utf8');
}

const launcherInfo = path.join(stagingDir, 'AssemblyInfoLauncher.cs');
const uninstallerInfo = path.join(stagingDir, 'AssemblyInfoUninstaller.cs');
const setupInfo = path.join(stagingDir, 'AssemblyInfoSetup.cs');

writeAssemblyInfo(launcherInfo, 'NetPulse Local', 'Monitoramento de Ativos de Rede, Descoberta ARP e Inventário');
writeAssemblyInfo(uninstallerInfo, 'Desinstalador NetPulse Local', 'Desinstalador do NetPulse Local');
writeAssemblyInfo(setupInfo, 'Instalador NetPulse Local', 'Assistente de Instalação do NetPulse Local');

// 3. Compilar executáveis nativos do aplicativo e do desinstalador
const launcherExe = path.join(portableDir, 'NetPulseLocal.exe');
const uninstallerExe = path.join(portableDir, 'UninstallNetPulse.exe');

runStep('Compilando NetPulseLocal.exe', cscPath, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${iconPath}`,
  `/out:${launcherExe}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  path.join(rootDir, 'installer', 'NetPulseLauncher.cs'),
  launcherInfo,
]);

runStep('Compilando UninstallNetPulse.exe', cscPath, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${iconPath}`,
  `/out:${uninstallerExe}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  path.join(rootDir, 'installer', 'NetPulseUninstaller.cs'),
  uninstallerInfo,
]);

// 4. Montar pasta portátil completa (release/NetPulse-Local-Portable)
console.log('\n==> Montando pacote portátil em release/NetPulse-Local-Portable...');
fs.copyFileSync(iconPath, path.join(portableDir, 'icon.ico'));
fs.cpSync(path.join(rootDir, 'dist'), path.join(portableDir, 'dist'), { recursive: true });
fs.cpSync(path.join(rootDir, 'dist-server'), path.join(portableDir, 'server'), { recursive: true });

// 4.1 Inclui LibreHardwareMonitor + NetPulseHardwareProbe se disponíveis em vendor/
const vendorLhmDir = path.join(rootDir, 'vendor', 'librehardwaremonitor');
const lhmDllPath = path.join(vendorLhmDir, 'LibreHardwareMonitorLib.dll');
if (fs.existsSync(lhmDllPath)) {
  const hwOutDir = path.join(portableDir, 'hardware');
  fs.mkdirSync(hwOutDir, { recursive: true });
  for (const file of fs.readdirSync(vendorLhmDir)) {
    if (/\.(dll|sys)$/i.test(file)) {
      fs.copyFileSync(path.join(vendorLhmDir, file), path.join(hwOutDir, file));
    }
  }
  runStep('Compilando NetPulseHardwareProbe.exe para pacote local', cscPath, [
    '/nologo',
    '/target:exe',
    '/optimize+',
    '/codepage:65001',
    `/out:${path.join(hwOutDir, 'NetPulseHardwareProbe.exe')}`,
    `/r:${lhmDllPath}`,
    path.join(rootDir, 'installer', 'NetPulseHardwareProbe.cs'),
  ]);
}

// 5. Compactar payload.zip via .NET ZipFile (sem Write-Progress)
const payloadZip = path.join(stagingDir, 'payload.zip');
runStep('Compactando payload.zip', 'powershell.exe', [
  '-NoProfile',
  '-Command',
  `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${portableDir}', '${payloadZip}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
]);

// 6. Compilar o instalador único auto-contido (com payload.zip embutido como recurso gerenciado + ícone próprio)
const installerFileName = `NetPulse-Local-Setup-${version}.exe`;
const installerOutPath = path.join(releaseDir, installerFileName);
if (fs.existsSync(installerOutPath)) fs.unlinkSync(installerOutPath);

runStep(`Compilando instalador único ${installerFileName}`, cscPath, [
  '/nologo',
  '/target:winexe',
  '/optimize+',
  '/codepage:65001',
  `/win32icon:${iconPath}`,
  `/resource:${payloadZip},NetPulsePayload.zip`,
  `/out:${installerOutPath}`,
  '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll',
  '/r:System.IO.Compression.dll',
  '/r:System.IO.Compression.FileSystem.dll',
  path.join(rootDir, 'installer', 'NetPulseSetup.cs'),
  setupInfo,
]);

// 6b. Salvar pacote portátil .zip pronto para distribuição
const portableZipPath = path.join(releaseDir, `NetPulse-Local-Portable-${version}.zip`);
if (fs.existsSync(portableZipPath)) fs.unlinkSync(portableZipPath);
fs.copyFileSync(payloadZip, portableZipPath);

// 7. Limpar arquivos temporários de staging
fs.rmSync(stagingDir, { recursive: true, force: true });

if (!fs.existsSync(installerOutPath)) {
  throw new Error(`O instalador esperado não foi gerado em ${installerOutPath}`);
}

const sizeMb = (fs.statSync(installerOutPath).size / (1024 * 1024)).toFixed(2);
const zipSizeMb = (fs.statSync(portableZipPath).size / (1024 * 1024)).toFixed(2);
console.log(`\n=============================================================`);
console.log(`Instalador e versão portátil gerados com sucesso!`);
console.log(`  Instalador (.exe): ${installerOutPath} (${sizeMb} MB)`);
console.log(`  Portátil (.zip):   ${portableZipPath} (${zipSizeMb} MB)`);
console.log(`  Pasta portátil:    ${portableDir}`);
console.log(`=============================================================`);
