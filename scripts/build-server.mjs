import { build } from 'esbuild';
import fs from 'fs';
import path from 'path';

const rootDir = process.cwd();
const outDir = path.join(rootDir, 'dist-server');
const runtimeDir = path.join(outDir, 'runtime');
const outNodeModules = path.join(outDir, 'node_modules');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(runtimeDir, { recursive: true });
fs.mkdirSync(outNodeModules, { recursive: true });

// 1. Empacota server.ts em um único arquivo CommonJS para rodar no Node.js portátil embutido
await build({
  entryPoints: [path.join(rootDir, 'server.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: path.join(outDir, 'server.cjs'),
  external: ['better-sqlite3', 'vite'],
  logLevel: 'info',
});

// 2. Copia o executável node.exe do sistema para rodar o servidor sem depender de Node no PC de destino
const nodeBin = process.execPath;
const targetNodeBin = path.join(runtimeDir, path.basename(nodeBin));
fs.copyFileSync(nodeBin, targetNodeBin);

// 3. Copia apenas o addon nativo better-sqlite3 e suas dependências mínimas (bindings, file-uri-to-path)
const nativePackages = ['better-sqlite3', 'bindings', 'file-uri-to-path'];
for (const pkgName of nativePackages) {
  const srcPkg = path.join(rootDir, 'node_modules', pkgName);
  const dstPkg = path.join(outNodeModules, pkgName);
  if (fs.existsSync(srcPkg)) {
    fs.cpSync(srcPkg, dstPkg, { recursive: true });
  }
}

console.log('Backend empacotado com sucesso em dist-server/ (com runtime Node.js e better-sqlite3).');
