import { spawn } from 'child_process';

const env = {
  ...process.env,
  NETPULSE_MODE: 'agent',
  PORT: process.env.PORT || '3010',
};

const isWin = process.platform === 'win32';
const cmd = isWin ? 'npx.cmd' : 'npx';

const child = spawn(cmd, ['tsx', 'server.ts'], {
  cwd: process.cwd(),
  env,
  stdio: 'inherit',
  shell: isWin,
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
