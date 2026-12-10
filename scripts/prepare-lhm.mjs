import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const rootDir = process.cwd();
const targetDir = path.join(rootDir, 'tools', 'LibreHardwareMonitor');
const exeTarget = path.join(targetDir, 'LibreHardwareMonitor.exe');

/**
 * Gera um LibreHardwareMonitor.config limpo e determinístico:
 * - Web Server ativo em 127.0.0.1:8085 sem autenticação
 * - Inicialização minimizada/oculta na bandeja (sem janela visível)
 * - Temperatura em Celsius (°C)
 * - Todos os grupos de sensores habilitados (CPU, RAM, GPU, Mainboard, Storage/SMART, NIC, Battery)
 */
export function buildDefaultLhmConfigXml() {
  return `<?xml version="1.0" encoding="utf-8"?>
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
`;
}

function copyLhmBinariesFromDir(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    // Nunca copiar o .config pessoal ou arquivos de debug (.pdb/.xml) gigantes desnecessários
    if (entry.name.toLowerCase() === 'librehardwaremonitor.config') continue;
    if (entry.name.toLowerCase().endsWith('.pdb')) continue;
    if (entry.name.toLowerCase().endsWith('.xml')) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      fs.cpSync(srcPath, dstPath, { recursive: true });
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

async function downloadLatestLhmRelease(dstDir) {
  console.log('==> Baixando release oficial do LibreHardwareMonitor via GitHub...');
  const apiUrl = 'https://api.github.com/repos/LibreHardwareMonitor/LibreHardwareMonitor/releases/latest';
  const res = await fetch(apiUrl, {
    headers: {
      'User-Agent': 'NetPulse-Local-Builder/1.1',
      Accept: 'application/vnd.github+json',
    },
  });
  if (!res.ok) {
    throw new Error(`Falha ao consultar GitHub Releases do LibreHardwareMonitor (HTTP ${res.status}).`);
  }
  const release = await res.json();
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const zipAsset =
    assets.find((a) => /^LibreHardwareMonitor.*\.zip$/i.test(a.name) && !/net472/i.test(a.name)) ||
    assets.find((a) => /^LibreHardwareMonitor.*\.zip$/i.test(a.name));

  if (!zipAsset || !zipAsset.browser_download_url) {
    throw new Error('Asset .zip oficial do LibreHardwareMonitor não encontrado na release mais recente.');
  }

  console.log(`==> Baixando ${zipAsset.name} (${release.tag_name})...`);
  const zipRes = await fetch(zipAsset.browser_download_url, {
    headers: { 'User-Agent': 'NetPulse-Local-Builder/1.1' },
  });
  if (!zipRes.ok) {
    throw new Error(`Falha ao baixar ${zipAsset.name} (HTTP ${zipRes.status}).`);
  }
  const buf = Buffer.from(await zipRes.arrayBuffer());
  const tmpDir = path.join(rootDir, 'release', '_lhm_download');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  const zipPath = path.join(tmpDir, 'lhm.zip');
  const extractDir = path.join(tmpDir, 'extracted');
  fs.writeFileSync(zipPath, buf);

  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${zipPath}', '${extractDir}')`,
    ],
    { stdio: 'inherit' },
  );

  // Localiza pasta onde está o LibreHardwareMonitor.exe
  let binRoot = extractDir;
  if (!fs.existsSync(path.join(binRoot, 'LibreHardwareMonitor.exe'))) {
    const subdirs = fs
      .readdirSync(extractDir, { withFileTypes: true })
      .filter((d) => d.isDirectory());
    for (const sd of subdirs) {
      const candidate = path.join(extractDir, sd.name);
      if (fs.existsSync(path.join(candidate, 'LibreHardwareMonitor.exe'))) {
        binRoot = candidate;
        break;
      }
    }
  }

  if (!fs.existsSync(path.join(binRoot, 'LibreHardwareMonitor.exe'))) {
    throw new Error('LibreHardwareMonitor.exe não encontrado após extração do pacote oficial.');
  }

  fs.rmSync(dstDir, { recursive: true, force: true });
  copyLhmBinariesFromDir(binRoot, dstDir);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

export async function ensureLibreHardwareMonitorBundled() {
  const localCandidates = [
    process.env.LHM_SOURCE_DIR?.trim(),
    'C:\\ANTIGRAVITY2\\LibreHardwareMonitor',
    path.join(rootDir, 'libs', 'LibreHardwareMonitor'),
  ].filter(Boolean);

  if (!fs.existsSync(exeTarget)) {
    let copiedFrom = null;
    for (const candidate of localCandidates) {
      if (fs.existsSync(path.join(candidate, 'LibreHardwareMonitor.exe'))) {
        console.log(`==> Copiando binários do LibreHardwareMonitor de ${candidate} para tools/LibreHardwareMonitor...`);
        copyLhmBinariesFromDir(candidate, targetDir);
        copiedFrom = candidate;
        break;
      }
    }

    if (!copiedFrom) {
      await downloadLatestLhmRelease(targetDir);
    }
  } else {
    console.log(`==> Binários do LibreHardwareMonitor já presentes em ${targetDir}`);
  }

  if (!fs.existsSync(exeTarget)) {
    throw new Error(`LibreHardwareMonitor.exe não encontrado em ${targetDir}`);
  }

  // Sempre grava o LibreHardwareMonitor.config pré-configurado (127.0.0.1:8085, minimizado, todos os sensores)
  const cfgPath = path.join(targetDir, 'LibreHardwareMonitor.config');
  fs.writeFileSync(cfgPath, buildDefaultLhmConfigXml(), 'utf8');

  // Copia também a DLL oficial para libs/LibreHardwareMonitorLib.dll (Camada 3 opcional)
  const dllSrc = path.join(targetDir, 'LibreHardwareMonitorLib.dll');
  if (fs.existsSync(dllSrc)) {
    const libsDir = path.join(rootDir, 'libs');
    fs.mkdirSync(libsDir, { recursive: true });
    fs.copyFileSync(dllSrc, path.join(libsDir, 'LibreHardwareMonitorLib.dll'));
  }

  console.log(`==> LibreHardwareMonitor pronto em ${targetDir} (config 127.0.0.1:8085 gravada).`);
  return targetDir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  ensureLibreHardwareMonitorBundled().catch((err) => {
    console.error('[ERRO] Falha ao preparar LibreHardwareMonitor:', err);
    process.exit(1);
  });
}
