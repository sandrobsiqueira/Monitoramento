import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

const rootDir = process.cwd();
const vendorDir = path.join(rootDir, 'vendor', 'librehardwaremonitor');
const dllPath = path.join(vendorDir, 'LibreHardwareMonitorLib.dll');

if (fs.existsSync(dllPath)) {
  console.log(`LibreHardwareMonitorLib.dll já disponível em ${vendorDir}`);
  process.exit(0);
}

fs.mkdirSync(vendorDir, { recursive: true });

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'NetPulse-Build/2.0',
      Accept: 'application/vnd.github+json',
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ao consultar ${url}`);
  }
  return res.json();
}

async function downloadFile(url, destPath) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'NetPulse-Build/2.0' },
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ao baixar ${url}`);
  }
  const arrBuf = await res.arrayBuffer();
  fs.writeFileSync(destPath, Buffer.from(arrBuf));
}

async function main() {
  console.log('Consultando última release oficial do LibreHardwareMonitor no GitHub...');
  const release = await fetchJson(
    'https://api.github.com/repos/LibreHardwareMonitor/LibreHardwareMonitor/releases/latest',
  );
  const tag = release.tag_name || 'latest';
  const assets = Array.isArray(release.assets) ? release.assets : [];

  // Prioriza o pacote .NET Framework 4.7.2 (LibreHardwareMonitor.zip ou *net472*.zip),
  // evitando pacotes .NET 8/9/10 que exigiriam runtime moderno na máquina cliente.
  const asset =
    assets.find((a) => /^LibreHardwareMonitor\.zip$/i.test(a.name)) ||
    assets.find((a) => /net472/i.test(a.name) && /\.zip$/i.test(a.name)) ||
    assets.find((a) => /\.zip$/i.test(a.name) && !/net\.?(?:6|7|8|9|10)/i.test(a.name)) ||
    assets.find((a) => /\.zip$/i.test(a.name));

  if (!asset || !asset.browser_download_url) {
    throw new Error('Não foi encontrado arquivo .zip compatível na release do LibreHardwareMonitor.');
  }

  const tmpZip = path.join(vendorDir, 'lhm-release.zip');
  const tmpExtract = path.join(vendorDir, '_extract');
  fs.rmSync(tmpExtract, { recursive: true, force: true });

  console.log(`Baixando ${asset.name} (${tag})...`);
  await downloadFile(asset.browser_download_url, tmpZip);

  console.log('Extraindo LibreHardwareMonitorLib.dll e dependências...');
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${tmpZip}', '${tmpExtract}')`,
    ],
    { stdio: 'inherit' },
  );

  // Copia todas as DLLs necessárias (LibreHardwareMonitorLib.dll, HidSharp.dll, DiskInfoToolkit.dll, etc.)
  function copyDllsRecursively(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        copyDllsRecursively(full);
      } else if (/\.(dll|sys|xml)$/i.test(entry.name)) {
        fs.copyFileSync(full, path.join(vendorDir, entry.name));
      }
    }
  }
  copyDllsRecursively(tmpExtract);

  fs.rmSync(tmpZip, { force: true });
  fs.rmSync(tmpExtract, { recursive: true, force: true });

  if (!fs.existsSync(dllPath)) {
    throw new Error('LibreHardwareMonitorLib.dll não encontrada após extração.');
  }

  fs.writeFileSync(
    path.join(vendorDir, 'version.json'),
    JSON.stringify({ tag, asset: asset.name, downloaded_at: new Date().toISOString() }, null, 2),
    'utf8',
  );

  const dlls = fs.readdirSync(vendorDir).filter((f) => f.endsWith('.dll'));
  console.log(`LibreHardwareMonitor (${tag}) pronto em vendor/librehardwaremonitor/: ${dlls.join(', ')}`);
}

main().catch((err) => {
  console.error('Falha ao baixar LibreHardwareMonitor:', err);
  process.exit(1);
});
